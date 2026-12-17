import { computed, inject, Injectable } from '@angular/core';
import { conversationOf } from '../features/home/conversations';
import { LearningStore } from '../learning.store';
import { NavigationService } from './navigation.service';
import { injectRecentWorkspaces } from './recent-places';
import { SHELL_LIBRARY } from './shell-ports';
import { showConversationEvent } from './top-bar.service';

/**
 * What App.tsx derived from the route and the library and handed down as props: the place being read or worked in,
 * the home conversation shown, recent workspaces, and the Ask / discuss hand-offs to the conversation composer.
 */
@Injectable({ providedIn: 'root' })
export class AppContext {
  private readonly navigation = inject(NavigationService);
  private readonly library = inject(SHELL_LIBRARY);
  private readonly learning = inject(LearningStore);

  readonly readingDocument = computed(() => {
    const id = this.navigation.route().documentId;
    return id ? this.library.data()?.documents.find(document => document.id === id) : undefined;
  });
  readonly currentWorkspaceId = computed(() => this.navigation.route().workspaceId ?? this.readingDocument()?.workspaceId);
  readonly currentWorkspace = computed(() => this.library.data()?.workspaces.find(workspace => workspace.id === this.currentWorkspaceId()));
  readonly currentArea = computed(() => {
    const id = this.navigation.route().areaId ?? this.currentWorkspace()?.areaId;
    return this.library.data()?.courses.find(area => area.id === id);
  });
  /** Home or a workspace shows the main conversation. */
  readonly conversationOpen = computed(() => this.navigation.route().view === 'home' || !!this.currentWorkspaceId());
  readonly recents = injectRecentWorkspaces(this.currentWorkspaceId, computed(() => this.library.data()?.workspaces));
  /** Home only: an earlier conversation shown read-only (`?conversation=`, or the one holding `?message=`). */
  readonly homeConversationId = computed(() => {
    const data = this.learning.data(), route = this.navigation.route();
    if (this.navigation.view() !== 'home' || !data) return undefined;
    return new URLSearchParams(this.navigation.location().search).get('conversation')
      || (route.target ? conversationOf(data, route.target) : undefined) || undefined;
  });

  openHomeConversation(id?: string) {
    this.navigation.go('/' + (id ? '?conversation=' + encodeURIComponent(id) : ''));
  }

  /** Puts a question in the composer: the workspace margin if one is open, else Home. */
  ask(question: string) {
    this.navigation.setChatStarter(question);
    if (this.currentWorkspaceId()) window.dispatchEvent(new CustomEvent(showConversationEvent));
    else this.navigation.go('/');
  }

  /** Starts a conversation on Home with this text (Settings' "discuss"). */
  openChat(starter: string) {
    this.navigation.setChatStarter(starter);
    this.navigation.go('/');
  }
}
