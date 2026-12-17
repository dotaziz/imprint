import { booleanAttribute, ChangeDetectionStrategy, Component, computed, effect, ElementRef, input, output, signal, untracked, viewChild, viewChildren } from '@angular/core';
import * as THREE from 'three';
import type { BlockResult, SceneBlock as SceneSpec } from '../../../shared/blocks';
import { UiAlertComponent } from '../../components/ui/alert.component';
import { UiButtonComponent } from '../../components/ui/button.component';
import { UiSliderComponent } from '../../components/ui/slider.component';
import type { BlockResultOf, BlockRevealOf, BlockSpecOf } from './block-types';

type Shape = Omit<SceneSpec['shapes'][number], 'name'>;
type SceneResult = Extract<BlockResult, { kind: 'scene' }>;
type View = SceneResult['view'];
type Orbit = { radius: number; theta: number; phi: number; target: THREE.Vector3 };

const KEY_STEP = Math.PI / 24;
const steps: Record<string, [number, number]> = { ArrowLeft: [KEY_STEP, 0], ArrowRight: [-KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP] };

function geometry(shape: Shape) {
  const [a, b, c] = shape.size.map(value => Math.max(0.05, Math.abs(value)));
  switch (shape.type) {
    case 'box': return new THREE.BoxGeometry(a, b, c);
    case 'sphere': return new THREE.SphereGeometry(a, 40, 24);
    case 'cylinder': return new THREE.CylinderGeometry(a, a, b, 40);
    case 'cone': return new THREE.ConeGeometry(a, b, 40);
    case 'torus': return new THREE.TorusGeometry(a, Math.min(b, a), 24, 64);
  }
}

/** Imprint's tokens, read from the page so the scene follows light and dark. */
function token(name: string) {
  return new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue(`--imprint-${name}`).trim() || 'gray');
}

const toView = (camera: THREE.Camera, orbit: Orbit): View => ({
  position: camera.position.toArray().map(v => Math.round(v * 1000) / 1000) as View['position'],
  target: orbit.target.toArray().map(v => Math.round(v * 1000) / 1000) as View['target'],
});

/** A 3D scene to turn (drag or arrow keys), cut and pick from. Parts are numbered; names are written or spoken, and shown in feedback. */
@Component({
  selector: 'app-scene-block',
  imports: [UiAlertComponent, UiButtonComponent, UiSliderComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `@if (failed()) {
      <div appUiAlert variant="destructive">This computer cannot draw 3D scenes.</div>
    } @else {
      <div class="scene-block">
        <div #stage class="scene-block-stage" tabindex="0" role="application" aria-label="3D scene. Arrow keys turn it; plus and minus zoom."
          (pointerdown)="pointerDown($event)" (pointermove)="pointerMove($event)" (pointerup)="pointerUp()" (pointercancel)="pointerUp()"
          (wheel)="wheel($event)" (keydown)="key($event)">
          @for (shape of spec().shapes; track $index; let index = $index) {
            @let name = reveal()?.shapes?.[index]?.name;
            @if (picking()) {
              <button appUiButton #tag variant="plain" class="scene-block-tag" [attr.data-selected]="selected().includes(index) || null" [attr.data-right]="right(index) ?? null"
                [attr.aria-pressed]="selected().includes(index)" [attr.aria-label]="label(index, name)" (click)="pick(index)">
                <span class="scene-block-tag-number">{{ index + 1 }}</span>@if (name) { <span class="scene-block-tag-name">{{ name }}</span> }
              </button>
            } @else {
              <span #tag class="scene-block-tag" [attr.data-selected]="selected().includes(index) || null" [attr.data-right]="right(index) ?? null"
                role="img" [attr.aria-label]="label(index, name)">
                <span class="scene-block-tag-number">{{ index + 1 }}</span>@if (name) { <span class="scene-block-tag-name">{{ name }}</span> }
              </span>
            }
          }
        </div>
        @if (spec().task === 'slice') {
          <div class="scene-block-slice">
            <app-ui-slider label="Cut" [min]="-1" [max]="1" [step]="0.02" [largeStep]="0.2" [value]="slice() ?? 1" [disabled]="locked()"
              (valueChange)="setSlice($event < 1 ? $event : null)" />
          </div>
        }
      </div>
    }`,
})
export class SceneBlockComponent {
  readonly spec = input.required<BlockSpecOf<'scene'>>();
  readonly result = input<BlockResultOf<'scene'>>();
  readonly locked = input(false, { transform: booleanAttribute });
  readonly reveal = input<BlockRevealOf<'scene'>>();
  readonly itemId = input('');
  readonly resultChange = output<BlockResultOf<'scene'>>();

  private readonly stage = viewChild<ElementRef<HTMLDivElement>>('stage');
  private readonly tags = viewChildren('tag', { read: ElementRef });
  protected readonly failed = signal(false);
  protected readonly selected = computed(() => this.result()?.selected ?? []);
  protected readonly slice = computed(() => this.result()?.slice ?? null);
  protected readonly picking = computed(() => this.spec().task === 'pick' && !this.locked());
  private api: { render: () => void; orbit: Orbit; camera: THREE.Camera; slice: (value: number | null) => void } | null = null;
  private drag: { x: number; y: number } | null = null;

  constructor() {
    effect(onCleanup => {
      const host = this.stage()?.nativeElement;
      const spec = this.spec();
      if (!host) return;
      untracked(() => {
        const dispose = this.mount(host, spec);
        if (dispose) onCleanup(dispose);
      });
    });
  }

  protected right(index: number) {
    const reveal = this.reveal();
    return reveal?.task === 'pick' ? reveal.picks.includes(index) : undefined;
  }
  protected label(index: number, name: string | undefined) { return `Part ${index + 1}${name ? `: ${name}` : ''}`; }

  private mount(host: HTMLDivElement, spec: BlockSpecOf<'scene'>) {
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
    catch { this.failed.set(true); return undefined; }
    renderer.localClippingEnabled = true;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    host.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    const plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
    const meshes = spec.shapes.map(shape => {
      const material = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.05, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(geometry(shape), material);
      mesh.position.set(...shape.position);
      mesh.rotation.set(...shape.rotation);
      scene.add(mesh);
      return mesh;
    });
    const lineMaterial = new THREE.LineBasicMaterial();
    for (const [a, b] of spec.links) {
      if (!meshes[a] || !meshes[b]) continue;
      scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([meshes[a].position, meshes[b].position]), lineMaterial));
    }
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(4, 6, 5);
    scene.add(sun);

    const bounds = new THREE.Box3().setFromObject(scene);
    const sphere = bounds.getBoundingSphere(new THREE.Sphere());
    const orbit: Orbit = { radius: Math.max(1, sphere.radius) * 3.2, theta: Math.PI / 5, phi: Math.PI / 2.6, target: sphere.center.clone() };
    const saved = this.result()?.view;
    if (saved) {
      const offset = new THREE.Vector3(...saved.position).sub(new THREE.Vector3(...saved.target));
      const spherical = new THREE.Spherical().setFromVector3(offset);
      Object.assign(orbit, { radius: spherical.radius, theta: spherical.theta, phi: spherical.phi, target: new THREE.Vector3(...saved.target) });
    }
    const width = bounds.max.x - bounds.min.x;
    const cut = (value: number | null) => {
      for (const mesh of meshes) mesh.material.clippingPlanes = value === null ? [] : [plane];
      if (value !== null) plane.constant = sphere.center.x + value * width / 2;
    };
    cut(this.result()?.slice ?? null);

    let frame = 0;
    const draw = () => {
      frame = 0;
      const box = host.getBoundingClientRect();
      if (!box.width) return;
      renderer.setSize(box.width, box.height, false);
      camera.aspect = box.width / box.height;
      camera.updateProjectionMatrix();
      camera.position.setFromSpherical(new THREE.Spherical(orbit.radius, orbit.phi, orbit.theta)).add(orbit.target);
      camera.lookAt(orbit.target);
      const tones = { accent: token('accent'), success: token('success'), danger: token('danger'), muted: token('muted'), text: token('text') };
      meshes.forEach((mesh, index) => mesh.material.color.copy(tones[spec.shapes[index].tone]));
      lineMaterial.color.copy(tones.muted);
      renderer.render(scene, camera);
      const tags = untracked(this.tags);
      meshes.forEach((mesh, index) => {
        const tag = tags[index]?.nativeElement as HTMLElement | undefined;
        if (!tag) return;
        const point = mesh.position.clone().project(camera);
        tag.style.left = `${(point.x + 1) / 2 * 100}%`;
        tag.style.top = `${(1 - point.y) / 2 * 100}%`;
        tag.hidden = point.z > 1;
      });
    };
    const render = () => { if (!frame) frame = requestAnimationFrame(draw); };
    this.api = { render, orbit, camera, slice: value => { cut(value); render(); } };
    const resize = new ResizeObserver(render);
    resize.observe(host);
    const themeWatch = new MutationObserver(render);
    themeWatch.observe(document.documentElement, { attributes: true });
    render();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      themeWatch.disconnect();
      this.api = null;
      scene.traverse(object => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Line) { object.geometry.dispose(); (object.material as THREE.Material).dispose(); }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }

  private emit(patch: Partial<SceneResult>) {
    if (this.locked() || !this.api) return;
    const current = this.result();
    this.resultChange.emit({ kind: 'scene', selected: current?.selected ?? [], slice: current?.slice ?? null, view: toView(this.api.camera, this.api.orbit), ...patch });
  }
  private turn(dx: number, dy: number) {
    const orbit = this.api?.orbit;
    if (!orbit) return;
    orbit.theta -= dx;
    orbit.phi = Math.min(Math.PI - 0.05, Math.max(0.05, orbit.phi - dy));
    this.api!.render();
  }
  private zoom(factor: number) {
    const orbit = this.api?.orbit;
    if (!orbit) return;
    orbit.radius = Math.min(400, Math.max(0.2, orbit.radius * factor));
    this.api!.render();
  }
  protected pointerDown(event: PointerEvent) {
    const stage = event.currentTarget as HTMLElement;
    if (event.target !== stage.querySelector('canvas')) return;
    this.drag = { x: event.clientX, y: event.clientY };
    stage.setPointerCapture(event.pointerId);
  }
  protected pointerMove(event: PointerEvent) {
    if (!this.drag) return;
    this.turn((event.clientX - this.drag.x) * 0.01, (event.clientY - this.drag.y) * 0.01);
    this.drag = { x: event.clientX, y: event.clientY };
  }
  protected pointerUp() { if (this.drag) { this.drag = null; this.emit({}); } }
  protected wheel(event: WheelEvent) { this.zoom(event.deltaY > 0 ? 1.08 : 1 / 1.08); this.emit({}); }
  protected key(event: KeyboardEvent) {
    if (event.target !== event.currentTarget) return;
    const step = steps[event.key];
    if (step) { event.preventDefault(); this.turn(step[0], step[1]); this.emit({}); }
    else if (event.key === '+' || event.key === '=') { event.preventDefault(); this.zoom(0.85); this.emit({}); }
    else if (event.key === '-') { event.preventDefault(); this.zoom(1 / 0.85); this.emit({}); }
  }
  protected pick(index: number) {
    const selected = this.selected();
    this.emit({ selected: selected.includes(index) ? selected.filter(i => i !== index) : [...selected, index].sort((a, b) => a - b) });
  }
  protected setSlice(value: number | null) {
    this.api?.slice(value);
    this.emit({ slice: value });
  }
}
