/** A shared deletion lifecycle. Confirm first; never report success before
 * the storage transaction completes. The caller owns its view state.
 * confirmDelete may answer synchronously or with a promise (modal dialog). */
interface DeleteOptions {
  message: string;
  remove: () => unknown;
  onStart?: () => void;
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
  confirmDelete?: (text: string) => boolean | Promise<boolean>;
}
export async function deleteWithConfirmation({
  message,
  remove,
  onStart = () => {},
  onSuccess = () => {},
  onError = () => {},
  confirmDelete = text => globalThis.confirm(text),
}: DeleteOptions) {
  const answer = confirmDelete(message);
  if (!(typeof answer === 'boolean' ? answer : await answer)) return false;
  try {
    onStart();
    await remove();
  } catch (error) {
    onError(error);
    return false;
  }
  onSuccess();
  return true;
}
