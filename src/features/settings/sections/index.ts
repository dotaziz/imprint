import type { Type } from '@angular/core';
import { AnsweringSectionComponent } from './answering-section.component';
import { AppearanceSectionComponent } from './appearance-section.component';
import { ImprintSectionComponent } from './imprint-section.component';
import { CheckInsSectionComponent } from './check-ins-section.component';
import { ConnectionsSectionComponent } from './connections-section.component';
import { DataSectionComponent } from './data-section.component';
import { LearningSectionComponent } from './learning-section.component';
import { NotesSectionComponent } from './notes-section.component';
import { PluginsSectionComponent } from './plugins-section.component';

/** A Settings section, shown one at a time at /settings?section=id. */
export interface SettingsSection { id: string; title: string; Component: Type<unknown> }

export const settingsSections: SettingsSection[] = [
  { id: 'imprint', title: 'Imprint', Component: ImprintSectionComponent },
  { id: 'learning', title: 'Learning', Component: LearningSectionComponent },
  { id: 'check-ins', title: 'Check-ins', Component: CheckInsSectionComponent },
  { id: 'answering', title: 'Answering', Component: AnsweringSectionComponent },
  { id: 'connections', title: 'Connections', Component: ConnectionsSectionComponent },
  { id: 'appearance', title: 'Appearance', Component: AppearanceSectionComponent },
  { id: 'notes', title: 'Your notes', Component: NotesSectionComponent },
  { id: 'plugins', title: 'Plugins', Component: PluginsSectionComponent },
  { id: 'data', title: 'Your data', Component: DataSectionComponent },
];

/** Ids from before the sections were merged, so old links still land. */
const formerIds: Record<string, string> = { tutor: 'imprint', spacing: 'learning', away: 'check-ins', devices: 'connections', about: 'data' };

export const findSection = (id: string | null) => {
  const wanted = id ? formerIds[id] ?? id : '';
  return settingsSections.find(section => section.id === wanted);
};
