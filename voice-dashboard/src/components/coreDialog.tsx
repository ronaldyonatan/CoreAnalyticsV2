import { ArrowRight, Building2, CircleAlert, CircleHelp, Orbit, X } from 'lucide-react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { getAppLanguage } from '../onboarding/spotlightLanguage';
import './coreDialog.css';

type Options = { title?: string; confirmLabel?: string; icon?: 'organization' };

// Use the browser's modal layer so a prompt also works inside a folder or full-screen editor.
function showDialog(message: string, confirmation: boolean, options: Options) {
  if (document.querySelector('dialog.ca-core-dialog')) return Promise.resolve(false);
  const id = getAppLanguage() === 'id';
  const close = id ? 'Tutup' : 'Close';
  const title = options.title ?? (confirmation ? (id ? 'Konfirmasi' : 'Confirmation') : (id ? 'Pemberitahuan' : 'Notice'));
  const Icon = options.icon === 'organization' ? Building2 : confirmation ? CircleHelp : CircleAlert;
  const dialog = document.createElement('dialog');
  dialog.className = 'ca-core-dialog';
  dialog.setAttribute('role', 'alertdialog');
  dialog.setAttribute('aria-labelledby', 'ca-dialog-title');
  dialog.setAttribute('aria-describedby', 'ca-dialog-message');
  document.body.append(dialog);
  const root = createRoot(dialog);
  return new Promise<boolean>(resolve => {
    // Keep shortcuts in the underlying editor from handling the same key.
    const isolateKeys = (event: KeyboardEvent) => {
      if (dialog.open) event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', isolateKeys, true);
    const finish = (accepted = false) => {
      dialog.onclose = null;
      dialog.close();
      window.removeEventListener('keydown', isolateKeys, true);
      dialog.remove();
      root.unmount();
      resolve(accepted);
    };
    dialog.oncancel = event => {
      event.preventDefault();
      finish();
    };
    dialog.onclose = () => finish();
    flushSync(() => root.render(<>
      <div className="ca-dialog-tab"><Orbit size={16} aria-hidden/> CoreAnalytics</div>
      <div className="ca-dialog-panel">
        <div className="ca-dialog-content">
          <span className="ca-dialog-icon"><Icon size={25} aria-hidden/></span>
          <div>
            <h2 id="ca-dialog-title">{title}</h2>
            <p id="ca-dialog-message">{message}</p>
          </div>
        </div>
        <div className="ca-dialog-actions">
          {confirmation && <button type="button" onClick={() => finish()}>{id ? 'Batal' : 'Cancel'}</button>}
          <button type="button" className="ca-dialog-primary" onClick={() => finish(true)}>
            {confirmation ? options.confirmLabel ?? (id ? 'Lanjutkan' : 'Continue') : close}
            {confirmation && <ArrowRight size={16} aria-hidden/>}
          </button>
        </div>
        <button type="button" className="ca-dialog-close" aria-label={id ? 'Tutup dialog' : 'Close dialog'} onClick={() => finish()}><X size={17}/></button>
      </div>
    </>));
    dialog.showModal();
  });
}

export function coreConfirm(message: string, options: Options = {}) {
  return showDialog(message, true, options);
}

export async function coreAlert(message: string, options: Pick<Options, 'title'> = {}) {
  await showDialog(message, false, options);
}
