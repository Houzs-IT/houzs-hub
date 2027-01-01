import type { ReactNode } from "react";

const TONES = { red: "bg-loz-red text-loz-red-ink", orange: "bg-loz-orange text-loz-orange-ink" };

export const Alert = ({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) => <div className={`rounded px-3 py-2 text-meta ${TONES[tone]}`}>{children}</div>;
