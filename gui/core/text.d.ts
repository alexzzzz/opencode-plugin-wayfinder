/** Text sanitising shared by the TUI width helper and the GitHub parser. */
/** Drops terminal control characters from external text; normal Unicode is untouched. */
export declare function cleanText(value: string): string;
