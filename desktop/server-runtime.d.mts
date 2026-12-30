export function serverRuntime(options: {
  platform?: NodeJS.Platform | string; packaged: boolean; resourcesPath: string; electron?: string; env?: NodeJS.ProcessEnv;
  exists?: (path: string) => boolean; find?: (binary: string) => string | null; works?: (node: string) => boolean;
}): { command: string; env: NodeJS.ProcessEnv };
