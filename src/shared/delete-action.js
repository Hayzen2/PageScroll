/** A shared deletion lifecycle. Confirm first; never report success before
 * the storage transaction completes. The caller owns its view state. */
export async function deleteWithConfirmation({
  message, remove, onStart = () => {}, onSuccess = () => {}, onError = () => {},
  confirmDelete = text => globalThis.confirm(text),
}) {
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
