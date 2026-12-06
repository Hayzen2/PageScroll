/** A shared deletion lifecycle. Confirm first; never report success before
 * the storage transaction completes. The caller owns its view state. */
interface DeleteOptions {
  message: string; remove: () => unknown; onStart?: () => void; onSuccess?: () => void;
  onError?: (error: unknown) => void; confirmDelete?: (text: string) => boolean;
}
export async function deleteWithConfirmation({
  message, remove, onStart = () => {}, onSuccess = () => {}, onError = () => {},
  confirmDelete = text => globalThis.confirm(text),
}: DeleteOptions) {
  if (!confirmDelete(message)) return false;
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
