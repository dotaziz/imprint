import { afterNextRender, afterRenderEffect, booleanAttribute, ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, input, output, signal, untracked, viewChild } from '@angular/core';
import { LucideCamera, LucideRotateCw } from '@lucide/angular';
import { injectCamera, type CameraController } from '../../camera';
import { errorText, requestJson } from '../../lib/api';
import { UiAlertComponent } from '../ui/alert.component';
import { UiButtonComponent } from '../ui/button.component';
import { UiImprintLoaderComponent } from '../ui/imprint-mark.component';
import { UiSelectComponent } from '../ui/select.component';

export type { CameraController } from '../../camera';

/**
 * `<app-photo-capture [camera]="camera" (captured)="…" (closed)="…" />`: a live camera view with source, rotation and
 * capture. With a shared `camera` this is a second preview of it; `primary` attaches as the camera's main view.
 * Create it only while shown (React mounted it with the dialog), since it starts the camera when created.
 */
@Component({
  selector: 'app-photo-capture',
  imports: [UiAlertComponent, UiButtonComponent, UiImprintLoaderComponent, UiSelectComponent, LucideCamera, LucideRotateCw],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<div class="photo-capture-view"><div [class]="'video-frame ' + (camera().rotation() % 180 ? 'sideways' : '')">
      @if (camera().mode() === 'native') {
        @if (camera().nativeFrameUrl(); as url) { <img #image [src]="url" alt="Live paper preview" [style.transform]="transform()" /> }
      } @else {
        <video #video autoplay muted playsinline [style.transform]="transform()"></video>
      }
      @if (connecting() || camera().starting()) { <span class="photo-capture-loading" role="status"><app-ui-imprint-loader [size]="36" />Connecting camera…</span> }
      @if (!connecting() && !camera().starting() && !camera().active()) { <svg lucideCamera [size]="32" aria-label="Camera disconnected" /> }
    </div></div>
    <div class="photo-capture-tools">
      <app-ui-select compact ariaLabel="Photo camera" [value]="selected()" [options]="options()" [disabled]="connecting() || camera().starting() || busy()" (valueChange)="choose($event)" />
      <button appUiButton variant="icon" aria-label="Rotate photo" (click)="camera().setRotation(rotate)"><svg lucideRotateCw [size]="18" /></button>
    </div>
    @if (error() || camera().error()) {
      <div appUiAlert variant="destructive" dismissible (dismiss)="error.set(''); camera().dismissError()">{{ error() || camera().error() }}</div>
    }
    <div class="photo-capture-actions"><button appUiButton variant="ghost" (click)="closed.emit()">Cancel</button>
      <button appUiButton variant="primary" [disabled]="connecting() || camera().starting() || busy()" [loading]="busy()" (click)="act()">{{ camera().active() ? 'Capture' : 'Connect camera' }} <svg lucideCamera [size]="15" /></button></div>`,
})
export class PhotoCaptureComponent {
  readonly camera = input.required<CameraController>();
  readonly primary = input(false, { transform: booleanAttribute });
  readonly captured = output<string>();
  readonly closed = output<void>();

  protected readonly nativeAvailable = signal(false);
  protected readonly connecting = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  private controller = new AbortController();
  protected readonly rotate = (value: number) => (value + 90) % 360;

  protected readonly transform = computed(() => `translate(-50%, -50%) rotate(${this.camera().rotation()}deg) scaleX(${this.camera().mirrored() ? -1 : 1})`);
  protected readonly options = computed(() => [
    ...(this.nativeAvailable() ? [{ value: 'native-ipevo', label: 'IPEVO · Mac connection' }] : []),
    ...this.camera().devices().map(device => ({ value: device.deviceId, label: device.label || 'Camera' })),
    { value: 'browser', label: 'Browser camera' },
  ]);
  protected readonly selected = computed(() => {
    const camera = this.camera();
    return camera.error() && !camera.active() ? '' : camera.mode() === 'native' ? 'native-ipevo' : camera.deviceId() || 'browser';
  });

  private readonly destroyRef = inject(DestroyRef);
  private readonly video = viewChild<ElementRef<HTMLVideoElement>>('video');
  private readonly image = viewChild<ElementRef<HTMLImageElement>>('image');

  constructor() {
    // The camera's element setters replace React's refs; register whichever element the mode renders.
    afterRenderEffect(() => {
      const camera = this.camera(), primary = this.primary();
      const video = this.video()?.nativeElement ?? null, image = this.image()?.nativeElement ?? null;
      untracked(() => {
        if (primary) { camera.setVideo(video); camera.setNativeImage(image); }
        else { camera.setPreviewVideo(video); camera.setPreviewImage(image); }
      });
    });
    afterNextRender(() => this.start());
    this.destroyRef.onDestroy(() => {
      const camera = this.camera();
      if (this.primary()) { camera.setVideo(null); camera.setNativeImage(null); }
      else { camera.setPreviewVideo(null); camera.setPreviewImage(null); }
    });
  }

  private start() {
    const camera = this.camera();
    this.nativeAvailable.set(camera.mode() === 'native');
    const startedHere = !camera.active() && !camera.starting();
    const controller = this.controller = new AbortController();
    this.connecting.set(startedHere);
    void requestJson<{ available: boolean }>('/api/camera/status', { signal: controller.signal }).then(async status => {
      this.nativeAvailable.set(status.available);
      if (startedHere && !controller.signal.aborted) await camera.startPreferred(status.available);
    }).catch(failure => { if (!controller.signal.aborted) this.error.set(errorText(failure)); })
      .finally(() => { if (!controller.signal.aborted) this.connecting.set(false); });
    this.destroyRef.onDestroy(() => { controller.abort(); if (startedHere) camera.stop(); });
  }

  protected choose(value: string) {
    this.error.set('');
    const camera = this.camera();
    void (value === 'native-ipevo' ? camera.startNative() : camera.start(value === 'browser' ? undefined : value));
  }

  protected act() {
    if (this.camera().active()) void this.capture();
    else void this.camera().startPreferred(this.nativeAvailable());
  }

  private async capture() {
    if (this.busy()) return;
    this.busy.set(true); this.error.set('');
    const signal = this.controller.signal;
    try { this.captured.emit(await this.camera().captureWhenReady(this.nativeAvailable(), signal)); }
    catch (failure) { if (!signal.aborted) this.error.set(errorText(failure)); }
    finally { if (!signal.aborted) this.busy.set(false); }
  }
}

/** LocalPhotoCapture: owns its camera and is its primary view. */
@Component({
  selector: 'app-local-photo-capture',
  imports: [PhotoCaptureComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<app-photo-capture [camera]="camera" primary (captured)="captured.emit($event)" (closed)="closed.emit()" />`,
})
export class LocalPhotoCaptureComponent {
  protected readonly camera = injectCamera();
  readonly captured = output<string>();
  readonly closed = output<void>();
}
