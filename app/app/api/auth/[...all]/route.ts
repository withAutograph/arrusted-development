import { CANVAS_AUTH_ENDPOINTS, withCanvasFrameCors } from "arrusted/auth/agent";
import { frameOrigins, getIdentity } from "../../../data/auth";
function handle(request: Request) {
  return withCanvasFrameCors(
    request,
    { origins: frameOrigins(), paths: CANVAS_AUTH_ENDPOINTS },
    (incoming) => getIdentity().auth.handler(incoming),
  );
}
export { handle as GET, handle as POST, handle as OPTIONS };
