import { useCallback, useEffect, useState } from "react";
import { errorText } from "./kit";

const TOAST_MS = 8000;

export const errorMessage = (error: unknown): string => errorText(error, "Something went wrong. Please try again.");

export function useToast(): { toast: string | null; flash: (text: string) => void; showError: (error: unknown) => void } {
  const [toast, setToast] = useState<string | null>(null);
  const flash = useCallback((text: string) => setToast(text), []);
  const showError = useCallback((error: unknown) => setToast(errorMessage(error)), []);
  useEffect(() => { if (!toast) return; const timeoutId = setTimeout(() => setToast(null), TOAST_MS); return () => clearTimeout(timeoutId); }, [toast]);
  return { toast, flash, showError };
}
