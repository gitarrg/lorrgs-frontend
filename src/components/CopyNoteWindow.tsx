import { FaCopy } from "react-icons/fa";
import { FaXmark } from "react-icons/fa6";
import { get_boss } from "../store/bosses";
import { get_dungeon } from "../store/dungeons";
import { get_difficulty_name } from "../store/fights";
import { get_spec } from "../store/specs";
import { get_spell_display } from "../store/spells";
import { toMMSS } from "../utils";
import { useAppDispatch, useAppSelector } from "../store/store_hooks";
import { useEffect, useRef, useState, ChangeEvent } from 'react'
import * as ui_store from "../store/ui"
import SimpleCaptcha from "./shared/SimpleCaptcha";
import style from "./CopyNoteWindow.module.scss";
import type Actor from "../types/actor";
import type Fight from "../types/fight";
import type Phase from "../types/phase";
import useCopyRateLimit from "../hooks/useCopyRateLimit";
import useUser from "../routes/auth/useUser";
import CopyTalentRow from "./CopyTalentRow";
import { get_talent_tree, load_talent_tree } from "../store/talent_trees";
import { has_talent_string } from "./Talents/talent_string";


/** Output format for the copy-note modal. */
export enum NoteFormat {
    MRT = "MRT",
    NSRT = "NSRT",
}

export enum NameInputMode {
    PLAYER_NAME = "player_name",
    PLAYER_SPEC = "player_spec",
}

type SpellDisplayMap = Record<number, boolean | undefined>;


/**
 * Finds the most recent phase in a fight that started before or at the given timestamp.
 *
 * @param fight - The fight object containing an array of phases.
 * @param timestamp - The timestamp to find the corresponding phase for.
 * @returns The latest phase that started before or at the given timestamp, or null if no phase exists.
 */
function get_phase_at_time(fight: Fight, timestamp: number): Phase | null {
    const phases = fight.phases;
    if (!phases?.length) return null;

    let result: Phase | null = null;

    for (const phase of phases) {
        if (phase.ts <= timestamp) {
            result = phase; // Keep updating until we find the latest valid phase
        } else {
            break; // Stop once we pass the timestamp
        }
    }

    return result;
}

/** What the note is for: a raid encounter (with its id) or a dungeon run (no id). */
interface NoteEncounter {
    /** encounter id of the raid boss (0: none or unknown) */
    id: number
    name: string
    /** a raid boss whose encounter id we don't know: the note can't be matched to the fight */
    unknown: boolean
}


/**
 * The encounter of a fight, for the note header.
 * A dungeon run is told apart by `fight.dungeon` (it has no encounter id).
 * A raid boss: its id from the zone data.
 * Rankings only load fights of the selected boss, but keep `fight.boss` on the first fight only: the others use the selected boss.
 * No such fallback on user reports: there the selected boss is stale (it gave wrong ids).
 */
function useNoteEncounter(fight: Fight | null | undefined): NoteEncounter {
    const mode = useAppSelector(ui_store.get_mode)
    const selected_boss_slug = useAppSelector(state => state.ui.boss_slug)
    const is_ranking = mode === "spec_ranking" || mode === "comp_ranking"
    const boss_slug = fight?.boss?.boss_slug ?? (is_ranking ? selected_boss_slug || undefined : undefined)
    const boss = useAppSelector(state => boss_slug ? get_boss(state, boss_slug) : null)
    const dungeon = useAppSelector(state => fight?.dungeon ? get_dungeon(state, fight.dungeon) : undefined)

    if (fight?.dungeon) {
        return { id: 0, name: dungeon?.name ?? fight.dungeon, unknown: false }
    }

    const id = boss?.id || 0
    const name = boss?.full_name ?? fight?.boss?.name ?? boss_slug ?? "Unknown"
    return { id, name, unknown: !id }
}


/**
 * One NSRT line: ordered `key:value` segments separated by `;`, trailing `;`.
 */
function format_nsrt_row(entries: readonly [string, string | number][]): string {
    return entries.map(([key, value]) => `${key}:${value}`).join(";") + ";";
}


/**
 * MRT-format ERT note lines.
 */
function get_note_mrt(
    name: string,
    player: Actor,
    fight: Fight,
    spell_display: SpellDisplayMap,
    dynamic: boolean,
): string {

    const rows: string[] = [];

    player.casts.forEach((cast) => {

        if (!spell_display[cast.id]) {
            return;
        }

        let ts = cast.ts;
        let trigger = "";

        let phase: Phase | null = null;
        if (dynamic) {
            phase = get_phase_at_time(fight, cast.ts);
        }

        if (phase) {
            ts -= phase.ts;
            trigger = `,p${phase.id}`;
        }

        const ts_string = toMMSS(ts / 1000, 1);
        rows.push(`{time:${ts_string}${trigger}} - ${name} {spell:${cast.id}}`);
    });
    return rows.join("\n");
}

/**
 * "Northern Sky Raid Tools" style note.
 */
function get_note_nsrt(
    name: string,
    player: Actor,
    fight: Fight,
    encounter: NoteEncounter,
    spell_display: SpellDisplayMap,
): string {

    const rows: string[] = [];

    // a dungeon run has no encounter id
    if (encounter.id) {
        rows.push(
            format_nsrt_row([
                ["EncounterID", encounter.id],
                ["Difficulty", get_difficulty_name(fight.difficulty)],
                ["Name", encounter.name],
            ]),
        );
    } else {
        rows.push(format_nsrt_row([["Name", encounter.name]]));
    }

    player.casts.forEach((cast) => {

        if (!spell_display[cast.id]) {
            return;
        }

        // key-value pairs for the row
        const pairs: [string, string | number][] = [];

        // let phase: Phase | null = null;
        const phase = get_phase_at_time(fight, cast.ts);

        // +2 because ph1 = from pull; ph2 = first real phase (phase.id = 0 -> 2)
        const phase_id = phase ? phase.id : 1;
        pairs.push(["ph", phase_id]);

        let ts = cast.ts;
        if (phase) {
            ts = cast.ts - phase.ts;
        }
        const seconds = (ts / 1000).toFixed(1);
        pairs.push(["time", seconds]);

        if (name) {
            pairs.push(["tag", name]);
        } else {
            // use tag based on spec id
            // TODO: ids need to be implemented on backend first
            // pairs.push(["tag", spec.id]);
        }

        pairs.push(["spellid", cast.id]);

        rows.push(format_nsrt_row(pairs));
    });

    return rows.join("\n");
}


/**
 * Get formatted note text based on current selection
 *
 * @param name - The name of the player
 * @param dynamic - Whether to use dynamic timers
 * @param noteFormat - The format of the note
 * @returns The formatted note text
 */
function get_formatted_note(
    name: string,
    noteFormat: NoteFormat,
    dynamic: boolean,
    encounter: NoteEncounter,
): string {

    const player = useAppSelector(ui_store.get_copynote_player);
    const spell_display = useAppSelector(get_spell_display) as SpellDisplayMap;
    const fight = useAppSelector(ui_store.get_copynote_fight);

    if (!player) {
        return "no player selected";
    }
    if (!fight) {
        return "no fight selected";
    }

    switch (noteFormat) {
        case NoteFormat.MRT:
            return get_note_mrt(
                name,
                player,
                fight,
                spell_display,
                dynamic
            );
        case NoteFormat.NSRT:
            return get_note_nsrt(
                name,
                player,
                fight,
                encounter,
                spell_display,
            );
    }
}


export default function CopyNoteWindow() {

    // React
    const [name, setName] = useState("");
    const [nameInputMode, setNameInputMode] = useState<NameInputMode>(NameInputMode.PLAYER_NAME);
    const lastManualNameRef = useRef("");
    const [isCopied, setIsCopied] = useState(false);
    const [useDynamicTimer, setUseDynamicTimer] = useState(false);
    const [noteFormat, setNoteFormat] = useState<NoteFormat>(NoteFormat.NSRT);
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [showCaptcha, setShowCaptcha] = useState(false); // show the captcha overlay
    const [nowMs, setNowMs] = useState(() => Date.now());

    // Redux
    const show_window = useAppSelector(ui_store.get_show_copynote)
    const fight = useAppSelector(ui_store.get_copynote_fight)
    const dispatch = useAppDispatch()
    const user = useUser()
    const boss = useAppSelector(state => fight?.boss?.boss_slug ? get_boss(state, fight.boss.boss_slug) : null)

    const player = useAppSelector(ui_store.get_copynote_player);
    const spec = useAppSelector(state => get_spec(state, player?.spec_slug));
    const talent_tree = useAppSelector(state => player ? get_talent_tree(state, player.spec_slug) : undefined);
    useEffect(() => { if (player) { dispatch(load_talent_tree(player.spec_slug)); } }, [player?.spec_slug]);
    // wait for the tree: without an import string (WoW Forever) there is nothing to copy
    const show_talents = talent_tree === null || (!!talent_tree && has_talent_string(talent_tree));

    // Rate limiting
    const is_paid_user = user.permissions.includes("dynamic_timers");
    const is_free_user = !is_paid_user;
    const note_key = `${fight?.report_id}:${fight?.fight_id}:${player?.source_id}`;
    const { canCopy, remainingUses, alreadyRecorded, nextExpiryAtMs, maxUses, recordCopy } = useCopyRateLimit(note_key);
    const attempt_counter = Math.abs(Math.min(0, remainingUses)); // count overflow as attempts

    let remaining_uses_class = "";
    if (remainingUses <= 2) { remaining_uses_class = "text-danger" }
    else if (remainingUses <= 0) { remaining_uses_class = "text-warning" }
    else { remaining_uses_class = "text-success" }

    const nextExpiryRemainingMs = nextExpiryAtMs ? Math.max(0, nextExpiryAtMs - nowMs) : null;
    const next_expiry_remaining_time = nextExpiryRemainingMs !== null ? toMMSS(nextExpiryRemainingMs / 1000) : null;
    const next_expiry_remaining_tooltip = next_expiry_remaining_time ? `next charge available in ${next_expiry_remaining_time}.` : null;


    // Close window when Escape key is pressed
    useEffect(() => {
        if (!show_window) {
            return;
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                dispatch(ui_store.set_show_copynote(false));
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [show_window, dispatch]);

    // Update name
    useEffect(() => {
        if (nameInputMode !== "player_spec") {
            return;
        }

        if (noteFormat === NoteFormat.NSRT) {
            setName(`${spec.id}`);
        } else if (noteFormat === NoteFormat.MRT) {
            const class_name = spec.class.name.toUpperCase();
            setName(`spec:${class_name}:${spec?.index}`);
        }

    }, [nameInputMode, noteFormat, spec?.id]);

    useEffect(() => {
        const solved = is_paid_user || remainingUses > 0 || alreadyRecorded;
        setShowCaptcha(!solved);
    }, [note_key, is_paid_user, canCopy, remainingUses, alreadyRecorded]);

    useEffect(() => {
        if (!show_window) {
            return;
        }

        const interval = setInterval(() => {
            setNowMs(Date.now());
        }, 1000);

        return () => clearInterval(interval);
    }, [show_window]);

    const phasesAvailable = boss?.phase_type === "dynamic" && Boolean(fight?.phases?.length)
    const dynamic = phasesAvailable && useDynamicTimer;

    // Generate Note
    const encounter = useNoteEncounter(fight);
    let note = get_formatted_note(name, noteFormat, dynamic, encounter);
    if (showCaptcha) {
        note = "You have reached the maximum number of copies for this note.\nPlease wait 15 minutes and try again.";
    }

    let dynTimerTooltip = "Use Dynamic Timers relative to combat events."
    if (!phasesAvailable) {
        dynTimerTooltip = "Dynamic Timers not available for this Fight."
    }
    if (noteFormat === NoteFormat.NSRT) {
        dynTimerTooltip = "Dynamic Timers are always enabled for NSRT format.";
    }


    function closeWindow() {
        dispatch(ui_store.set_show_copynote(false));
    }

    async function doCopy() {
        await navigator.clipboard.writeText(note);
        setIsCopied(true);
        setTimeout(() => {
            setIsCopied(false);
        }, 1500);
    }

    async function textAreaClicked() {
        if (is_paid_user) {
            await doCopy();
            return;
        }

        if (is_free_user && canCopy) {
            recordCopy();
            await doCopy();
            return;
        }

        // Rate limited -- captcha overlay is already shown via `show_captcha`
    }

    async function onCaptchaVerify() {
        // record the solve
        // this should trigger the "showCaptcha" state to be false
        recordCopy();
    }

    function nameInputChanged(event: ChangeEvent<HTMLInputElement>) {
        const value = event.target.value;
        lastManualNameRef.current = value;
        setName(value);
    }

    function nameInputModeChanged(event: ChangeEvent<HTMLSelectElement>) {
        const mode = event.target.value as NameInputMode;
        setNameInputMode(mode);
        if (mode === "player_name") {
            setName(lastManualNameRef.current);
        }
    }


    if (!show_window) {
        return null;
    }

    /*
        Main Render
    */
    const noteBody = (
        <>
                {/* Settings */}
                <div className="d-grid grid-cols-2 mb-1">
                    <select
                        className={`${style.name_dropdown} mb-0`}
                        value={nameInputMode}
                        onChange={nameInputModeChanged}
                    >
                        <option value="player_name">Player Name</option>
                        <option value="player_spec">Player Spec</option>
                    </select>
                    <input
                        onChange={nameInputChanged}
                        disabled={nameInputMode === "player_spec"}
                        autoFocus={nameInputMode === "player_name"}
                        value={name}
                        placeholder="Name or Nickname"
                    ></input>

                    <label>Note Format:</label>
                    <div
                        className={style.noteFormatToggle}
                        role="group"
                        aria-label="Note format"
                    >
                        <button
                            type="button"
                            className={["button border rounded", style.noteFormatBtn].join(" ")}
                            data-note-format="mrt"
                            aria-pressed={noteFormat === NoteFormat.MRT}
                            aria-label="use Method Raid Tools Note format"
                            data-tooltip="use Method Raid Tools / Smart CD Reminder format"
                            data-tooltip-size="small"
                            onClick={() => setNoteFormat(NoteFormat.MRT)}
                        >
                            MRT
                        </button>
                        <button
                            type="button"
                            className={["button border rounded", style.noteFormatBtn].join(" ")}
                            data-note-format="nsrt"
                            aria-pressed={noteFormat === NoteFormat.NSRT}
                            aria-label="use Northern Sky Note Format"
                            data-tooltip="use Northern Sky Note Format"
                            data-tooltip-size="small"
                            onClick={() => setNoteFormat(NoteFormat.NSRT)}
                        >
                            NSRT
                        </button>
                    </div>


                    <label
                        className={!phasesAvailable || noteFormat === NoteFormat.NSRT ? "text-muted" : ""}>
                        use dynamic timer:
                    </label>
                    <div className="d-flex">
                        <input
                            className={style.dynamic_timer_checkbox}
                            type="checkbox"
                            onChange={() => setUseDynamicTimer(!useDynamicTimer)}
                            checked={phasesAvailable && useDynamicTimer || noteFormat === NoteFormat.NSRT} // always enabled for NSRT
                            disabled={!phasesAvailable || noteFormat === NoteFormat.NSRT} // only disable for MRT
                            data-tooltip={dynTimerTooltip}
                            data-tooltip-size="small"
                        />
                    </div>
                </div>

                {/* Note */}
                <div className={style.textarea} data-blur={showCaptcha}>
                    <textarea
                        ref={textareaRef}
                        readOnly
                        className="border rounded"
                        onClick={textAreaClicked}
                        onFocus={() => textareaRef.current?.select()}

                        value={note}
                    >
                    </textarea>

                    {/* Captcha overlay */}
                    {showCaptcha &&
                        <div className={style.captcha_overlay}>
                            <div className={style.captcha_content}>

                                <SimpleCaptcha onVerify={onCaptchaVerify} attempt_counter={attempt_counter} />

                                <p className={style.upsell}>
                                    <a href="https://www.patreon.com/c/lorrgs" target="_blank" rel="noopener noreferrer">
                                        Legendary Patrons
                                    </a>
                                    <span className="text-muted">&nbsp;get unlimited copies.</span>
                                </p>
                            </div>
                        </div>
                    }

                    {isCopied && <div className={style.notification}>note copied to clipboard.</div>}
                </div>

                {/* Usage counter */}
                <div className={`${style.usage_counter} ${remaining_uses_class}`}>
                    {is_paid_user
                        ? <span className={style.unlimited_badge}>unlimited copies.</span>
                        : <span
                            data-tooltip={next_expiry_remaining_tooltip}
                        >{remainingUses}/{maxUses} instant copies per 15 minutes.</span>
                    }
                </div>

                {/* Info & Disclaimer */}
                {noteFormat === NoteFormat.NSRT && encounter.unknown &&
                    <div className="p-2 text-warning">
                        ⚠️ Unknown encounter: add its <code>EncounterID:</code> to the first line, or NSRT can't match the note to the boss.
                    </div>
                }
                <div className="p-2 wow-mage">
                    🛈 Show/hide Spells on the Timeline to include/exclude them in the Note
                </div>
                <div className="p-2 wow-rogue">
                    ⚠️ Blind Copy/Pasting Timings does not guarantee the same results.<br />
                    Make sure to adjust according to your guilds comp and killtime.
                </div>

        </>
    );

    return (
        <div
            className={style.modal}
            onClick={(event) => {
                if (event.target === event.currentTarget) {
                    closeWindow()
                }
            }}
        >
            <div className="p-2 bg-dark rounded border">

                {/* Header */}
                <div className={`${style.header} mb-2`}>
                    <h3><FaCopy /> Copy</h3>
                    <FaXmark onClick={closeWindow} />
                </div>

                {show_talents && <>
                    <h4 className={style.section_title}>Talents</h4>
                    <CopyTalentRow />
                    <hr className={style.divider} />
                </>}

                <h4 className={style.section_title}>Note</h4>
                {noteBody}

            </div>
        </div >
    )
}
