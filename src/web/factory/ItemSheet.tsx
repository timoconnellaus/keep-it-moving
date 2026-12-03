import { useEffect, useRef } from "react";
import type { FactoryItem, FactoryView } from "../../shared/factory.js";
import { ItemView } from "./Item.js";
import { itemUrl } from "./logic.js";
import { CloseIcon, ExpandIcon } from "./parts.js";

/**
 * An item, opened over the floor: a sheet at the side, or from the bottom
 * on a phone. It shows the item's page; "Full page" opens that page.
 * Escape and a click outside close it.
 */
export function ItemSheet({
  view,
  item,
  onClose,
}: {
  view: FactoryView;
  item: FactoryItem;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  // Opened as a modal: closing it is the dialog's to report.
  const modal = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    if (typeof element.showModal === "function") {
      element.showModal();
      modal.current = true;
    } else element.setAttribute("open", "");
  }, []);
  const close = () => {
    const element = dialog.current;
    if (modal.current && element?.open) element.close();
    else onClose();
  };
  return (
    <dialog
      ref={dialog}
      className="item-sheet"
      aria-label={`${item.id}: ${item.title}`}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) close();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        close();
      }}
    >
      <div className="item-sheet-bar">
        <span className="item-id">{item.id}</span>
        <span className="spacer" />
        <a className="pbtn" href={itemUrl(view.id, item.id)}>
          <ExpandIcon /> Full page
        </a>
        <button
          type="button"
          className="pbtn icon"
          aria-label="Close"
          onClick={close}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="item-sheet-body">
        <ItemView view={view} item={item} />
      </div>
    </dialog>
  );
}
