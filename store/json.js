export const toJson = (value) => (value == null ? null : JSON.stringify(value))
export const fromJson = (text) => (text == null ? null : JSON.parse(text))
