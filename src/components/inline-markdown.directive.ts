import { Directive, effect, ElementRef, inject, input } from '@angular/core';
import { inlineMarkdown } from '../markdown';

/** Renders a short line of text with inline Markdown and math, such as a grader's note. */
@Directive({ selector: '[appInlineMarkdown]' })
export class InlineMarkdownDirective {
  readonly appInlineMarkdown = input.required<string>();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // Sanitized by DOMPurify in inlineMarkdown; Angular's own sanitizer would strip KaTeX's inline styles.
    effect(() => { this.host.nativeElement.innerHTML = inlineMarkdown(this.appInlineMarkdown()); });
  }
}
