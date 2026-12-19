// A script element ends at an HTML closing tag even inside a JSON string.
// Encode the delimiter in JSON so parsers still recover the original text.
export const serializeJsonLd = (data: Record<string, unknown>) =>
  JSON.stringify(data).replaceAll("<", "\\u003c");
