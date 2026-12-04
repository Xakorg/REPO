import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import vm from "vm";

/**
 * Xakteir Edge Functions.
 *
 * SECURITY — READ BEFORE ENABLING
 * -------------------------------
 * This route runs author-written code inside Node's `vm` module. Node's own
 * documentation is explicit that `vm` IS NOT A SECURITY MECHANISM:
 *
 *   "The vm module is not a security mechanism. Do not use it to run untrusted
 *    code." — https://nodejs.org/api/vm.html
 *
 * `runInContext` shares the host's object graph, so a sandbox escape is a
 * routine exercise: reaching `this.constructor.constructor('return process')()`
 * from inside the context hands the code the real `process`, and from there the
 * service-account credentials this server holds. The `timeout` option only
 * bounds synchronous execution and does not confine access.
 *
 * An escape here would be total: the Admin SDK on this server can read and
 * write every user's documents. That is why execution is OFF unless
 * `XAKTEIR_EDGE_FUNCTIONS=1` is set explicitly on the server, and why it must
 * only ever be enabled on an instance whose blast radius is acceptable. This is
 * a stated limitation of the feature, not a claim of containment.
 */
const EDGE_FUNCTIONS_ENABLED = process.env.XAKTEIR_EDGE_FUNCTIONS === "1";

export async function GET(req: NextRequest, props: { params: Promise<{ funcId: string }> }) {
  return handleRequest(req, props.params);
}

export async function POST(req: NextRequest, props: { params: Promise<{ funcId: string }> }) {
  return handleRequest(req, props.params);
}

export async function PUT(req: NextRequest, props: { params: Promise<{ funcId: string }> }) {
  return handleRequest(req, props.params);
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ funcId: string }> }) {
  return handleRequest(req, props.params);
}

async function handleRequest(request: NextRequest, paramsPromise: Promise<{ funcId: string }>) {
  if (!EDGE_FUNCTIONS_ENABLED) {
    // Fail closed. The sandbox is not a boundary, so the feature is not
    // offered unless an operator has consciously accepted the risk.
    return NextResponse.json(
      {
        error:
          "Xakteir Edge Functions are disabled on this server. Running author-supplied code requires " +
          "XAKTEIR_EDGE_FUNCTIONS=1, and Node's vm module does not contain it — enable only where that is acceptable.",
      },
      { status: 503 }
    );
  }

  const { funcId } = await paramsPromise;

  const db = getAdminDb();
  const snapshot = await db.collectionGroup("functions").where("id", "==", funcId).limit(1).get();

  if (snapshot.empty) {
    return NextResponse.json({ error: "Xakteir Edge Function not found or offline." }, { status: 404 });
  }

  const funcData = snapshot.docs[0].data();
  const code = funcData.code;

  if (funcData.status !== "Active") {
    return NextResponse.json({ error: "Function is not active." }, { status: 403 });
  }

  // Transform standard ES Modules `export default` to CommonJS for the VM sandbox
  let runnableCode = code.replace(/export\s+default\s+(async\s+)?function\s*\(/g, "module.exports = $1function(");
  runnableCode = runnableCode.replace(/export\s+default\s+\(/g, "module.exports = (");
  runnableCode = runnableCode.replace(/export\s+default\s+([a-zA-Z0-9_]+)/g, "module.exports = $1");

  const sandbox = {
    module: { exports: {} as any },
    console: {
      log: (...args: any[]) => console.log(`[Edge ${funcId}]`, ...args),
      error: (...args: any[]) => console.error(`[Edge ${funcId}] ERROR:`, ...args),
      warn: (...args: any[]) => console.warn(`[Edge ${funcId}] WARN:`, ...args),
    },
    fetch: fetch,
    setTimeout,
    clearTimeout,
    Buffer,
    URL,
  };

  try {
    vm.createContext(sandbox);
    vm.runInContext(runnableCode, sandbox, { timeout: 5000 });
    
    const handler = sandbox.module.exports;
    
    if (typeof handler !== "function") {
      return NextResponse.json({ error: "Function must export default a handler function." }, { status: 500 });
    }

    let responseBody: any = null;
    let responseStatus = 200;
    let responseHeaders = new Headers();
    let isFinished = false;

    // Mock Express Response
    const resMock = {
      status: (code: number) => {
        responseStatus = code;
        return resMock;
      },
      json: (data: any) => {
        responseBody = JSON.stringify(data);
        responseHeaders.set("Content-Type", "application/json");
        isFinished = true;
      },
      send: (data: any) => {
        if (typeof data === "object") {
          responseBody = JSON.stringify(data);
          responseHeaders.set("Content-Type", "application/json");
        } else {
          responseBody = data;
          if (!responseHeaders.has("Content-Type")) responseHeaders.set("Content-Type", "text/plain");
        }
        isFinished = true;
      },
      setHeader: (key: string, value: string) => {
        responseHeaders.set(key, value);
        return resMock;
      }
    };

    // Mock Express Request
    const reqMock = {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers.entries()),
      query: Object.fromEntries(request.nextUrl.searchParams.entries()),
      body: request.method !== "GET" && request.method !== "HEAD" 
        ? await request.json().catch(() => null) 
        : null,
    };

    // Execute User Code
    await handler(reqMock, resMock);

    return new NextResponse(responseBody || "", {
      status: responseStatus,
      headers: responseHeaders
    });

  } catch (e: any) {
    console.error(`[Edge ${funcId}] Crash:`, e);
    return NextResponse.json({ error: "Execution crashed", details: e.message }, { status: 500 });
  }
}
