// Legacy ui_toast: top-right notifications, plus the "Restart Now / Restart Later" dialog.
import { useEffect } from 'react';

const lines = (s) =>
  String(s ?? '')
    .split(/<br\s*\/?>/i)
    .flatMap((part, i) => (i ? [<br key={i} />, part] : [part]));

function Toast({ t, dismiss }) {
  useEffect(() => {
    const timer = setTimeout(() => dismiss(t.id), (t.displayTime || 3) * 1000);
    return () => clearTimeout(timer);
  }, [t, dismiss]);
  return (
    <div className="toast" role="status" onClick={() => dismiss(t.id)}>
      {t.topic && <div className="toast-topic">{t.topic}</div>}
      <div className="toast-msg">{lines(t.message)}</div>
    </div>
  );
}

/** The Tilt Pi dialog box (also used by pages for their own dialogs, e.g. "More information..."). */
export function DialogBox({ title, children, ok = 'OK', onOk, cancel, onCancel, className = '' }) {
  return (
    <div className="dialog-scrim">
      <div className={'dialog ' + className} role="dialog" aria-modal="true">
        {title && <h2>{title}</h2>}
        {children}
        <div className="dialog-actions">
          {cancel && <button type="button" onClick={onCancel}>{cancel}</button>}
          <button type="button" onClick={onOk}>{ok}</button>
        </div>
      </div>
    </div>
  );
}

function Dialog({ t, dismiss, send }) {
  const close = (confirm) => {
    dismiss(t.id);
    if (confirm && t.dialog.command) send(t.dialog.command);
  };
  return (
    <DialogBox title={t.topic} ok={t.dialog.ok || 'OK'} onOk={() => close(true)}
      cancel={t.dialog.cancel} onCancel={() => close(false)}>
      <p>{lines(t.message)}</p>
    </DialogBox>
  );
}

export default function Toasts({ toasts, dismiss, send }) {
  const dialog = toasts.find((t) => t.dialog);
  return (
    <>
      <div className="toasts">
        {toasts.filter((t) => !t.dialog).map((t) => (
          <Toast key={t.id} t={t} dismiss={dismiss} />
        ))}
      </div>
      {dialog && <Dialog t={dialog} dismiss={dismiss} send={send} />}
    </>
  );
}
