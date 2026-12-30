import { inject, Injectable } from '@angular/core';
import { courseTint, leastUsedTint, type CourseTint, type LibraryView, type OrganizeAction, type OrganizeProposal } from '../../../shared/library';
import { requestJson } from '../../lib/api';
import { ToastStore } from '../../components/ui/toast.store';
import { LibraryStore, type Placement } from '../library/library.store';

/** A destination chosen in the picker; titles mark an area or workspace that does not exist yet. */
export type PlaceChoice = { areaId: string; workspaceId: string; newAreaTitle?: string; newWorkspaceTitle?: string };
export type OrganizeTarget = { areaTitle: string; tint: CourseTint; workspaceTitle: string; workspaceId: string; created: boolean; areaCreated: boolean; documents: { id: string; title: string }[] };

const base = '/api/library/proposals/';

export function choiceActions(choice: PlaceChoice, documentIds: string[]): OrganizeAction[] {
  return [
    ...(choice.newAreaTitle ? [{ kind: 'create_area' as const, areaId: choice.areaId, title: choice.newAreaTitle }] : []),
    ...(choice.newWorkspaceTitle ? [{ kind: 'create_workspace' as const, workspaceId: choice.workspaceId, areaId: choice.areaId, title: choice.newWorkspaceTitle }] : []),
    ...documentIds.map(documentId => ({ kind: 'place' as const, documentId, areaId: choice.areaId, workspaceId: choice.workspaceId })),
  ];
}

/** useOrganize(library): deciding organise proposals and moving resources. Same members as the hook; reads LibraryStore itself. */
@Injectable({ providedIn: 'root' })
export class OrganizeStore {
  private readonly library = inject(LibraryStore);
  private readonly toasts = inject(ToastStore);

  private async decide(id: string, action: 'accept' | 'undo' | 'change', body?: unknown) {
    this.library.applyView(await requestJson<LibraryView>(base + encodeURIComponent(id) + '/' + action, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) }));
  }

  /** Accepts as proposed, or with the learner's own names for workspaces the proposal creates. */
  accept(proposal: OrganizeProposal, names: Record<string, string> = {}) {
    const renamed = proposal.actions.map(action => action.kind === 'create_workspace' && names[action.workspaceId]?.trim() && names[action.workspaceId].trim() !== action.title
      ? { ...action, title: names[action.workspaceId].trim() } : action);
    return renamed.some((action, index) => action !== proposal.actions[index])
      ? this.decide(proposal.id, 'change', { actions: renamed }) : this.decide(proposal.id, 'accept');
  }
  undo(id: string) { return this.decide(id, 'undo'); }
  change(proposal: OrganizeProposal, choice: PlaceChoice) { return this.decide(proposal.id, 'change', { actions: choiceActions(choice, proposal.documentIds) }); }
  async dismiss(id: string) {
    this.library.putProposal(await requestJson<OrganizeProposal>(base + encodeURIComponent(id) + '/dismiss', { method: 'POST' }));
  }

  /** Applies a learner's own move, creating the chosen area or workspace first, and offers to put the resource back. */
  async place(documentId: string, choice: PlaceChoice) {
    const before = this.library.data()?.documents.find(item => item.id === documentId);
    if (choice.workspaceId && before?.workspaceId === choice.workspaceId) return;
    const previous: Placement = before?.courseId && before.workspaceId ? { courseId: before.courseId, workspaceId: before.workspaceId } : {};
    const areaId = choice.newAreaTitle ? (await this.library.createCourse(choice.newAreaTitle)).id : choice.areaId;
    const workspaceId = choice.newWorkspaceTitle ? (await this.library.createWorkspace(areaId, choice.newWorkspaceTitle)).id : choice.workspaceId;
    await this.library.placeDocument(documentId, { courseId: areaId, workspaceId });
    const title = choice.newWorkspaceTitle ?? this.library.data()?.workspaces.find(item => item.id === workspaceId)?.title ?? 'the workspace';
    this.toasts.show(`Moved to ${title}`, { label: 'Undo', run: () => this.library.placeDocument(documentId, previous) });
  }

  /** Where a proposal puts things, named from the library (or from the proposal for what it creates). Reads the library signal. */
  targets(proposal: OrganizeProposal): OrganizeTarget[] {
    const data = this.library.data();
    const createdAreas = new Map(proposal.actions.flatMap(action => action.kind === 'create_area' ? [[action.areaId, action.title]] : []));
    const createdWorkspaces = new Map(proposal.actions.flatMap(action => action.kind === 'create_workspace' ? [[action.workspaceId, action]] : []));
    const destinations = new Map<string, string>();
    for (const action of proposal.actions) {
      if (action.kind === 'place') destinations.set(action.workspaceId, action.areaId);
      if (action.kind === 'merge_workspaces') destinations.set(action.intoWorkspaceId, data?.workspaces.find(item => item.id === action.intoWorkspaceId)?.areaId ?? '');
      if (action.kind === 'create_workspace' && !destinations.has(action.workspaceId)) destinations.set(action.workspaceId, action.areaId);
    }
    return [...destinations].map(([workspaceId, areaId]) => {
      const area = data?.courses.find(item => item.id === areaId);
      const workspace = data?.workspaces.find(item => item.id === workspaceId);
      return {
        workspaceId,
        areaTitle: area?.title ?? createdAreas.get(areaId) ?? 'Area',
        tint: area ? courseTint(area) : leastUsedTint(data?.courses ?? []),
        workspaceTitle: workspace?.title ?? createdWorkspaces.get(workspaceId)?.title ?? 'Workspace',
        created: !workspace,
        areaCreated: !area,
        documents: proposal.actions.flatMap(action => action.kind === 'place' && action.workspaceId === workspaceId
          ? [{ id: action.documentId, title: data?.documents.find(item => item.id === action.documentId)?.title ?? 'Resource' }] : []),
      };
    });
  }
}
export type Organize = OrganizeStore;
