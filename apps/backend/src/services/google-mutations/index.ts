import { GoogleContactsMutationsService } from "./contacts-mutations.js";

/** Public Google mutations facade. Import path compatibility is preserved by ../google-mutations.ts. */
export class GoogleMutationsService extends GoogleContactsMutationsService {}

export type { GoogleMutationsDependencies } from "./helpers.js";
export { classifyCalendarModifyAction } from "./helpers.js";
