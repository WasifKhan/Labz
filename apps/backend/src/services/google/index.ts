import { GoogleDriveReadService } from "./drive-read.js";

/** Public Google service facade. Import path compatibility is preserved by ../google.ts. */
export class GoogleService extends GoogleDriveReadService {}

export { GoogleAccountMismatchError } from "./identity.js";
