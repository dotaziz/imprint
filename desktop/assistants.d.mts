export interface Assistant { id: 'claude' | 'codex'; name: string; binary: string; serverVariable: 'CLAUDE_CODE_BIN' | 'CODEX_BIN' }
export interface FoundAssistant extends Assistant { path: string | null }
interface SearchOptions { env?: Record<string, string | undefined>; platform?: string; home?: string; exists?: (path: string) => boolean }
export const ASSISTANTS: Assistant[];
export function searchFolders(options?: Omit<SearchOptions, 'exists'>): string[];
export function findCommand(binary: string, options?: SearchOptions): string | null;
export function findAssistants(options?: SearchOptions): FoundAssistant[];
export function assistantEnv(found: (FoundAssistant & { state?: string })[], env?: Record<string, string | undefined>, options?: Omit<SearchOptions, 'exists' | 'env'>): Record<string, string>;
export type SignInState = 'ready' | 'signedOut' | 'apiKey' | 'unknown' | 'missing';
export interface CheckedAssistant extends FoundAssistant { state: SignInState; plan?: string | null; method?: string | null }
export function assistantPath(found: FoundAssistant[], options?: Omit<SearchOptions, 'exists'>): string;
export function claudeSignIn(stdout: string): { state: SignInState; plan?: string | null; method?: string | null };
export function codexSignIn(output: string, exitCode: number): { state: SignInState };
export function checkAssistants(found: FoundAssistant[], env?: Record<string, string | undefined>): Promise<CheckedAssistant[]>;
export function anyUsable(checked: { state: SignInState }[]): boolean;
