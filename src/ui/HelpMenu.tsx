import { useTranslation } from "react-i18next";
import { DropdownMenu } from "./DropdownMenu";
import { HelpIcon } from "./icons/HelpIcon";
import { docPage } from "./docPages";

/** Opens the User's Guide, in the current UI language, in a new tab. */
export function openGuide(lang: string) {
  window.open(docPage("guide", lang), "_blank", "noopener,noreferrer");
}

/**
 * The header's "?" button: a small menu with the User's Guide and the
 * keyboard-shortcut sheet. The `?` key still opens the sheet directly.
 */
export function HelpMenu({ onShortcuts }: { onShortcuts: () => void }) {
  const { t, i18n } = useTranslation();
  return (
    <DropdownMenu
      groups={[
        {
          items: [
            { value: "guide", label: t("help.title") },
            {
              value: "shortcuts",
              label: (
                <>
                  {t("shortcuts.title")}
                  <span className="dd-item-tag">?</span>
                </>
              ),
            },
          ],
        },
      ]}
      onSelect={(value) => (value === "guide" ? openGuide(i18n.language) : onShortcuts())}
      className="nav-btn icon-only shortcuts-btn"
      title={t("help.menu")}
      ariaLabel={t("help.menu")}
      trigger={<HelpIcon size={18} />}
    />
  );
}
