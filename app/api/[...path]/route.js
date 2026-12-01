// Serverless API entry (used on Vercel). The self-hosted server answers /api
// itself via Express before requests reach Next.js; both share the same
// handler in server/http/handlers.js.
import { handleWebRequest } from '@/server/serverless';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = (request) => handleWebRequest(request);
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
