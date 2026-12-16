/** Reports a consistency finding: the feature or derived wall it names, the JSON Pointer, and the message. */
export type Report = (feature: string, path: string, message: string) => void;
