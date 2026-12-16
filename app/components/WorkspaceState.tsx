"use client";

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { AnalyzeResponse, ScanState, WorkspaceTab } from "@/lib/uiTypes";

/**
 * Workspace state that outlives route changes.
 *
 * The workspace lives on `/` while the public eval report lives on `/evals`.
 * Keeping the parsed portfolio here lets "Back to Workspace" return to the
 * exact screen the user left instead of the empty upload landing page. Nothing
 * is written to storage: a reload still starts clean and uploads stay in
 * memory only.
 */
interface WorkspaceStateValue {
  data: AnalyzeResponse | null;
  setData: Dispatch<SetStateAction<AnalyzeResponse | null>>;
  tab: WorkspaceTab;
  setTab: Dispatch<SetStateAction<WorkspaceTab>>;
  newlyIndexed: Set<string>;
  setNewlyIndexed: Dispatch<SetStateAction<Set<string>>>;
  scan: Record<string, ScanState>;
  setScan: Dispatch<SetStateAction<Record<string, ScanState>>>;
}

const WorkspaceStateContext = createContext<WorkspaceStateValue | null>(null);

export function WorkspaceStateProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AnalyzeResponse | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>("overview");
  const [newlyIndexed, setNewlyIndexed] = useState<Set<string>>(new Set());
  const [scan, setScan] = useState<Record<string, ScanState>>({});

  const value = useMemo(
    () => ({ data, setData, tab, setTab, newlyIndexed, setNewlyIndexed, scan, setScan }),
    [data, tab, newlyIndexed, scan],
  );

  return <WorkspaceStateContext.Provider value={value}>{children}</WorkspaceStateContext.Provider>;
}

export function useWorkspaceState(): WorkspaceStateValue {
  const context = useContext(WorkspaceStateContext);
  if (!context) {
    throw new Error("useWorkspaceState must be used inside WorkspaceStateProvider");
  }
  return context;
}
