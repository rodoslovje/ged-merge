import { createContext, useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { usePopoverKeyboard } from "../keyboard/usePopoverKeyboard";
import { BackButton } from "./BackButton";
import { ChartTrailNav } from "./ChartTrail";
import { MenuIcon } from "./icons/MenuIcon";
import { usePhone } from "./usePhone";
import { useChartSettings } from "./ChartSettingsContext";
import { usePublishedView } from "./PublishedView";

// The shared full-page chart/report scaffold: Back button + title toolbar with
// the settings/export actions on the right, then the controls row (kind
// switcher and direction toggle left, legend right). Every hub page (pedigree
// trees, relationship, timeline, report) renders inside this one skeleton, so
// the layout and its CSS hooks stay identical across kinds; the pages differ
// only in what they pour into the slots and the canvas below.
//
// On a phone the toolbar is one row — Back, the title, a ☰ — and the actions
// and the controls row fold into the ☰'s panel, so the chart keeps the screen.

/** The element beside the chart that the chart options are set into (see
 *  ChartSettings) — null on a phone, where there is no room beside a chart
 *  and the options open as a popover instead. */
const ChartDockContext = createContext<HTMLElement | null>(null);
export const useChartDock = (): HTMLElement | null => useContext(ChartDockContext);

interface Props {
  /** Translated label for where Back lands. */
  backLabel: string;
  onBack: () => void;
  /** Contents of the page's `<h2 class="tree-title">`. */
  title: ReactNode;
  /** Toolbar controls right of the title (ChartSettings + ExportMenu). */
  actions?: ReactNode;
  /** Left side of the controls row (kind switcher, direction toggle). The row
   *  is omitted entirely when both sides are empty. */
  controlsLeft?: ReactNode;
  /** Right side of the controls row (the legend). */
  controlsRight?: ReactNode;
  /** Everything below the controls row: any extra control rows, then the
   *  canvas wrap with its overlays (minimap, zoom, detail panel). */
  children: ReactNode;
}

export function ChartPage({ backLabel, onBack, title, actions, controlsLeft, controlsRight, children }: Props) {
  const phone = usePhone();
  const { settings } = useChartSettings();
  const published = usePublishedView();
  const hasControls = !!(controlsLeft || controlsRight);
  // Held in state, not a ref: the options portal into it, and must render
  // again once it exists.
  const [dock, setDock] = useState<HTMLElement | null>(null);
  return (
    <ChartDockContext.Provider value={phone ? null : dock}>
    <div className={`tree-page${settings.emphasizeDirect ? " chart-direct" : ""}`}>
      <div className="tree-toolbar">
        {/* The family website leaves going back to the browser's own Back: its
            charts are pages with addresses, not an overlay to close. */}
        {!published && <BackButton label={backLabel} shortcutHint="Esc" onClick={onBack} />}
        <ChartTrailNav />
        <h2 className="tree-title">{title}</h2>
        {phone ? (
          <ChartMenu>
            {actions && <div className="chart-menu-actions">{actions}</div>}
            {hasControls && (
              <div className="tree-controls chart-menu-controls">
                <div className="tree-controls-left">{controlsLeft}</div>
                {controlsRight}
              </div>
            )}
          </ChartMenu>
        ) : (
          actions
        )}
      </div>
      {!phone && hasControls && (
        <div className="tree-controls">
          <div className="tree-controls-left">{controlsLeft}</div>
          {controlsRight}
        </div>
      )}
      {/* The chart, and beside it the options panel while it is open. The
          wrapper is there on a phone too, so that crossing the breakpoint
          does not remount the chart. */}
      <div className="chart-body">
        <div className="chart-main">{children}</div>
        {!phone && <aside className="chart-dock" ref={setDock} />}
      </div>
    </div>
    </ChartDockContext.Provider>
  );
}

/** The phone chart's ☰: a toggle and the panel holding the chart's controls. */
function ChartMenu({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { containerRef, triggerRef, onTriggerKeyDown } = usePopoverKeyboard(open, setOpen);
  return (
    <div className="chart-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        className={`nav-btn icon-only chart-menu-btn${open ? " open" : ""}`}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="true"
        aria-expanded={open}
        title={t("chart.menu.title")}
        aria-label={t("chart.menu.title")}
      >
        <MenuIcon size={18} />
      </button>
      {open && <div className="chart-menu-panel">{children}</div>}
    </div>
  );
}
