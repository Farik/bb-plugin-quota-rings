// The "provider id → icon name" field keeps a local draft: typing changes the text only, and the
// value is sent by an explicit Save click. The rules below are the ones a DOM test would guard.

/**
 * May the field send a save now? There is nothing to send without a local edit, and a request that
 * is still running is never doubled. An empty draft is a real value and can be saved.
 */
export function canSaveIconMap(draft: string | null, saving: boolean): boolean {
  return draft !== null && !saving;
}

/**
 * The draft after the server confirmed `sent`: only a draft that is still exactly what was sent is
 * cleared (then the confirmed value is shown); a text typed after the click is kept.
 */
export function draftAfterSave(current: string | null, sent: string): string | null {
  return current === sent ? null : current;
}
