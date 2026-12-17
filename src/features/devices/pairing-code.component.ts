import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { encode } from 'uqr';

/** PairingCode: the pairing link as a QR code, drawn as one SVG path. */
@Component({
  selector: 'app-pairing-code',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: 'display: contents' },
  template: `<svg class="devices-code" [attr.viewBox]="'0 0 ' + code().size + ' ' + code().size" role="img" aria-label="Pairing code" shape-rendering="crispEdges">
    <path [attr.d]="code().path" />
  </svg>`,
})
export class PairingCodeComponent {
  readonly url = input.required<string>();

  protected readonly code = computed(() => {
    const { size, data } = encode(this.url(), { ecc: 'M', border: 2 });
    let path = '';
    data.forEach((row, y) => row.forEach((dark, x) => { if (dark) path += `M${x} ${y}h1v1h-1z`; }));
    return { size, path };
  });
}
