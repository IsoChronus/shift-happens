import { createContext, useContext, type ReactNode } from "react";

export interface DialogShellMeta {
  title: string;
  subtitle?: ReactNode;
  busy?: boolean;
  className?: string;
  footer?: ReactNode;
  onClose?: () => void;
}

export interface ReviewDialogHostApi {
  readonly set: (owner: symbol, meta: DialogShellMeta) => void;
  readonly clear: (owner: symbol) => void;
}

export const ReviewDialogContext = createContext<ReviewDialogHostApi | null>(
  null,
);

export function useInsideReviewDialog() {
  return useContext(ReviewDialogContext) !== null;
}
