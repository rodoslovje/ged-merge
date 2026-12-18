import { useTranslation } from "react-i18next";
import { usePopoverKeyboard } from "../keyboard/usePopoverKeyboard";
import { NotebookIcon } from "./icons/NotebookIcon";
import { AddPersonIcon } from "./icons/AddPersonIcon";
import { ChartIcon } from "./icons/ChartIcon";
import { GearIcon } from "./icons/GearIcon";
import { HelpIcon } from "./icons/HelpIcon";
import { openGuide } from "./HelpMenu";
import { MenuIcon } from "./icons/MenuIcon";
import { SearchIcon } from "./icons/SearchIcon";

// The header's ☰ menu. On a phone the header can hold the brand, the mode tabs
// and one button — not the file pills and five icon buttons as well; on a
// narrow desktop it holds the three icons the row gives up. Everything that
// doesn't fit lives here, in one panel, rather than being hidden: the file
// pills used to be `display: none` below 880px, which left no way at all to see
// or change the loaded files.
//
// Toggle-button + outside-click popover, like ExportMenu / ChartSettings, with
// the same menu keyboard. Open state is owned by the caller.

export interface AppMenuFile {
  /** "Main" / "Incoming". */
  label: string;
  fileName: string;
  accent: "main" | "incoming";
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  files: AppMenuFile[];
  /** Opens the file-info panel, where the loaders live. */
  onOpenFiles: () => void;
  onCharts?: () => void;
  onSearch?: () => void;
  onAddPerson?: () => void;
  /** Write a research note for later. */
  onResearchNote?: () => void;
  onSettings: () => void;
  /** The keyboard-shortcut sheet — narrow desktop only: a phone has no keyboard. */
  onShortcuts?: () => void;
}

export function AppMenu({
  open,
  onOpenChange,
  files,
  onOpenFiles,
  onCharts,
  onSearch,
  onAddPerson,
  onResearchNote,
  onSettings,
  onShortcuts,
}: Props) {
  const { t, i18n } = useTranslation();
  const { containerRef, triggerRef, close, onTriggerKeyDown } = usePopoverKeyboard(open, onOpenChange, { arrows: true });

  /** Run an action and close the panel behind it. */
  function pick(run: () => void) {
    close();
    run();
  }

  return (
    <div className="app-menu" ref={containerRef}>
      <button
        ref={triggerRef}
        className={`nav-btn icon-only app-menu-btn${open ? " open" : ""}`}
        onClick={() => onOpenChange(!open)}
        onKeyDown={onTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("menu.title")}
        aria-label={t("menu.title")}
      >
        <MenuIcon size={18} />
      </button>
      {open && (
        <div className="app-menu-panel" role="menu" aria-label={t("menu.title")}>
          {files.length > 0 && (
            <div className="app-menu-group">
              <p className="app-menu-label">{t("menu.files")}</p>
              {files.map((f) => (
                <button
                  key={f.accent}
                  role="menuitem"
                  className={`app-menu-file gm-file ${f.accent}`}
                  onClick={() => pick(onOpenFiles)}
                >
                  <span className="app-menu-file-name">{f.fileName}</span>
                  <span className="app-menu-file-role">{f.label}</span>
                </button>
              ))}
              <button role="menuitem" className="app-menu-item app-menu-files-more" onClick={() => pick(onOpenFiles)}>
                {t("menu.files.manage")}
              </button>
            </div>
          )}
          <div className="app-menu-group">
            {onCharts && (
              <button role="menuitem" className="app-menu-item" onClick={() => pick(onCharts)}>
                <ChartIcon size={17} /> {t("edit.charts.button")}
              </button>
            )}
            {onSearch && (
              <button role="menuitem" className="app-menu-item" onClick={() => pick(onSearch)}>
                <SearchIcon size={17} /> {t("globalSearch.title")}
              </button>
            )}
            {onAddPerson && (
              <button role="menuitem" className="app-menu-item" onClick={() => pick(onAddPerson)}>
                <AddPersonIcon size={17} /> {t("edit.addNewPerson")}
              </button>
            )}
            {onResearchNote && (
              <button role="menuitem" className="app-menu-item" onClick={() => pick(onResearchNote)}>
                <NotebookIcon size={17} /> {t("research.quickAdd")}
              </button>
            )}
            <button role="menuitem" className="app-menu-item" onClick={() => pick(onSettings)}>
              <GearIcon size={17} /> {t("settings.title")}
            </button>
            <button role="menuitem" className="app-menu-item" onClick={() => pick(() => openGuide(i18n.language))}>
              <HelpIcon size={17} /> {t("help.title")}
            </button>
            {onShortcuts && (
              <button role="menuitem" className="app-menu-item" onClick={() => pick(onShortcuts)}>
                <HelpIcon size={17} /> {t("shortcuts.title")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
