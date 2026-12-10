import * as constants from "./constants";
import Stage from "./Stage";
import TimelineTooltip from "./TimelineTooltip";
import { get_fights } from "../../store/fights";
import type Fight from "../../types/fight";
import { get_is_loading } from "../../store/ui";
import { useAppSelector } from "../../store/store_hooks";
import { useRef, useEffect } from "react";
import { get_view_settings } from "../../store/report_links";

export default function TimelineCanvas() {
    //////////////////////////////////////
    // HOOKS
    //
    const ref = useRef<HTMLDivElement>(null); // container div for the canvas
    const stage_ref = useRef<Stage>(null); // canvas itself
    const stage_fights = useRef<Fight[]>(null); // fights the stage was last built with
    const stage_spells = useRef<object>(null); // spells the stage was last built with (casts of unknown spells are dropped)

    // state vars
    const mode = useAppSelector((state) => state.ui.mode);
    const is_loading = useAppSelector(get_is_loading);
    const fights = useAppSelector(get_fights);
    const ui_settings = useAppSelector((state) => state.ui.settings);
    const all_spells = useAppSelector((state) => state.spells.all_spells);
    const spell_display = useAppSelector((state) => state.spells.spell_display);
    const selected_spells = useAppSelector((state) => state.spells.selected_spells);
    const filters = useAppSelector((state) => state.ui.filters);
    const pull_selection = useAppSelector((state) => state.ui.pull_selection);
    const phase_selection = useAppSelector((state) => state.ui.phase_selection);
    const view_settings = useAppSelector(get_view_settings);
    const hide_unselected = view_settings.hide_unselected_pulls;
    const timestamps = view_settings.timestamps;

    //////////////////////////////////////
    // Listeners
    //

    // initial creation
    useEffect(() => {
        // dispatch({type: "ui/set_loading", key: "stage", value: true})
        if (!ref.current) {
            return;
        }
        stage_ref.current = new Stage({ container: ref.current });
    }, []);

    // Update: ui.mode
    useEffect(() => {
        stage_ref.current!.MODE = mode;
    }, [mode]);

    useEffect(() => {
        if (is_loading) {
            return;
        } // not ready yet
        if (fights === stage_fights.current && all_spells === stage_spells.current) { return } // only a loading flag changed: no need to rebuild
        stage_fights.current = fights
        stage_spells.current = all_spells
        stage_ref.current!.set_pull_view({ selection: pull_selection, hide_unselected, timestamps, phase_selection });
        stage_ref.current!.set_fights(fights);

        // initial values
        stage_ref.current!.handle_event(constants.EVENT_APPLY_FILTERS, filters);
        stage_ref.current!.handle_event(constants.EVENT_DISPLAY_SETTINGS, ui_settings);
    }, [is_loading, fights, all_spells]);

    // Pass trough UI Settings like "show_cooldown", "show_duration"
    useEffect(() => {
        stage_ref.current!.handle_event(constants.EVENT_DISPLAY_SETTINGS, ui_settings);
    }, [ui_settings]);

    // update spell visibility
    useEffect(() => {
        stage_ref.current!.handle_event(constants.EVENT_SPELL_DISPLAY, spell_display);
    }, [spell_display]);

    useEffect(() => {
        stage_ref.current!.handle_event(constants.EVENT_SPELL_SELECTED, selected_spells);
    }, [selected_spells]);

    // dungeon runs: selected pulls, cut out or dimmed, run or pull time
    useEffect(() => {
        stage_ref.current!.set_pull_view({ selection: pull_selection, hide_unselected, timestamps, phase_selection });
    }, [pull_selection, phase_selection, hide_unselected, timestamps]);

    // (spell display changes re-apply the filters inside the stage, when needed)
    useEffect(() => {
        stage_ref.current!.handle_event(constants.EVENT_APPLY_FILTERS, filters);
    }, [filters]);

    //////////////////////////////////////
    // Render
    //
    return (
        <div className="flex-grow-1 overflow-hidden">
            <div ref={ref} id="player_timelines_container" />
            <TimelineTooltip />
        </div>
    );
}
