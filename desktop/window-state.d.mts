export interface Area { x: number; y: number; width: number; height: number }
export function placeWindow(saved: unknown, workAreas: Area[]): { bounds: Partial<Area> & { width: number; height: number }; maximized: boolean };
