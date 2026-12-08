/** An accessible confirmation built on the native modal <dialog>: focus is
 * trapped and restored by the browser, Escape cancels, and the safe choice
 * receives initial focus so Enter never deletes by accident. */
export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel: string;
}

export function confirmDialog({ title, message, confirmLabel }: ConfirmOptions): Promise<boolean> {
  if (typeof HTMLDialogElement !== 'function') return Promise.resolve(globalThis.confirm(`${title}\n\n${message}`));
  const dialog = document.createElement('dialog');
  dialog.className =
    'm-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-scrim';
  dialog.setAttribute('aria-labelledby', 'confirm-title');
  dialog.setAttribute('aria-describedby', 'confirm-message');
  const form = document.createElement('form');
  form.method = 'dialog';
  form.className = 'flex flex-col gap-2 p-5';
  const heading = document.createElement('h2');
  heading.id = 'confirm-title';
  heading.className = 'text-base font-semibold';
  heading.textContent = title;
  const body = document.createElement('p');
  body.id = 'confirm-message';
  body.className = 'wrap-anywhere text-sm leading-relaxed text-muted';
  body.dir = 'auto';
  body.textContent = message;
  const actions = document.createElement('div');
  actions.className = 'mt-3 flex flex-wrap justify-end gap-2 max-[359px]:[&>button]:flex-1';
  const cancel = document.createElement('button');
  cancel.className = 'btn btn-secondary';
  cancel.value = 'cancel';
  cancel.textContent = 'Cancel';
  cancel.autofocus = true;
  const confirm = document.createElement('button');
  confirm.className = 'btn btn-danger-solid';
  confirm.value = 'confirm';
  confirm.textContent = confirmLabel;
  actions.append(cancel, confirm);
  form.append(heading, body, actions);
  dialog.append(form);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener(
      'close',
      () => {
        resolve(dialog.returnValue === 'confirm');
        dialog.remove();
      },
      { once: true },
    );
    // A click on the backdrop (outside the form box) cancels.
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close('cancel');
    });
    dialog.showModal();
  });
}
