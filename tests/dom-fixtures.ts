/** Deliberately small DOM doubles; only the exercised API is implemented. */
export class TestElement {
  style: { visibility?: string; display?: string } = {};
  value?: number | string;
  textContent = '';
  title = '';
  hidden?: boolean;
  disabled?: boolean;
  attributes = new Map<string, string>();
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  removeAttribute(key: string) {
    this.attributes.delete(key);
    if (key === 'value') this.value = undefined;
  }
}
