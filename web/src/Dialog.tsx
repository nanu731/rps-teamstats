import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

function afterExit(dialog: HTMLDialogElement | null, action: () => void) {
  if (!dialog || matchMedia("(prefers-reduced-motion: reduce)").matches)
    return action();
  if (dialog.classList.contains("leaving")) return;
  dialog.classList.add("leaving");
  const fade = dialog.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 100,
    fill: "forwards",
  });
  void fade.finished.then(
    () => {
      if (dialog.isConnected) action();
      fade.cancel();
      dialog.classList.remove("leaving");
    },
    () => {},
  );
}

const Dismiss = createContext<() => void>(() => {});
export function DialogBack({
  children,
  disabled,
  className,
}: {
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const dismiss = useContext(Dismiss);
  return (
    <button
      type="button"
      className={className}
      data-dialog-back
      disabled={disabled}
      onClick={dismiss}
    >
      {children}
    </button>
  );
}

export function ActionDialog({
  title,
  body,
  icon = "?",
  onClose,
  children,
}: {
  title: string;
  body?: ReactNode;
  icon?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const trigger =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (trigger) {
      const r = trigger.getBoundingClientRect();
      const offset = (v: number) => Math.max(-10, Math.min(10, v / 12)) + "px";
      dialog.style.setProperty(
        "--from-x",
        offset(r.left + r.width / 2 - window.innerWidth / 2),
      );
      dialog.style.setProperty(
        "--from-y",
        offset(r.top + r.height / 2 - window.innerHeight / 2),
      );
    }
    dialog.showModal();
    dialog
      .querySelector<HTMLButtonElement>("[data-dialog-back]:not(:disabled)")
      ?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  const dismiss = () => afterExit(ref.current, onClose);
  return (
    <dialog
      ref={ref}
      className="action-dialog"
      aria-labelledby={label}
      onCancel={(e) => {
        e.preventDefault();
        if (!ref.current?.querySelector("[data-dialog-back]:disabled"))
          dismiss();
      }}
    >
      <span className="dialog-symbol" aria-hidden="true">
        {icon}
      </span>
      <h2 id={label}>{title}</h2>
      {body && <div className="dialog-body">{body}</div>}
      <Dismiss.Provider value={dismiss}>{children}</Dismiss.Provider>
    </dialog>
  );
}

let asking = false;
export function confirmAction(
  title: string,
  body: string,
  confirmLabel: string,
  cancelLabel = "Cancel",
): Promise<boolean> {
  if (asking) return Promise.resolve(false);
  asking = true;
  const trigger = document.activeElement;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  return new Promise((resolve) => {
    const finish = (confirm: boolean) => {
      const current = !trigger || trigger.isConnected;
      root.unmount();
      host.remove();
      asking = false;
      resolve(confirm && current);
    };
    root.render(
      <ActionDialog title={title} body={body} onClose={() => finish(false)}>
        <div className="actions">
          <DialogBack>{cancelLabel}</DialogBack>
          <button
            className="primary"
            onClick={(e) =>
              afterExit(e.currentTarget.closest("dialog"), () => finish(true))
            }
          >
            {confirmLabel}
          </button>
        </div>
      </ActionDialog>,
    );
  });
}
