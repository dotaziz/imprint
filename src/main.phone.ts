import { bootstrapApplication } from '@angular/platform-browser';
import { PhoneRootComponent } from './phone/phone-root.component';
import { phoneConfig } from './phone/phone.config';

bootstrapApplication(PhoneRootComponent, phoneConfig).catch((error: unknown) => console.error(error));
