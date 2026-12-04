import { NextResponse } from 'next/server';

/**
 * Web search.
 *
 * Provider keys come ONLY from the environment. These were previously hardcoded
 * fallbacks committed to source, which leaked two live third-party API keys to
 * anyone who could read the repository. A missing key now skips that provider
 * instead of silently spending a stolen one.
 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const q = searchParams.get('q') || '';
    if (!q) {
      return NextResponse.json({ results: [] });
    }

    // Try Tavily First
    try {
      const tavilyKey = process.env.TAVILY_API_KEY;
      if (tavilyKey) {
        const tavilyRes = await fetch("https://api.tavily.com/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: tavilyKey,
            query: q
          })
        });

        if (tavilyRes.ok) {
          const data = await tavilyRes.json();
          if (data && data.results && Array.isArray(data.results)) {
            const results = data.results.map((item: any) => ({
              title: item.title || '',
              url: item.url || '',
              description: item.content || item.snippet || ''
            }));
            return NextResponse.json({ results });
          }
        }
      }
    } catch (e) {
      console.warn(`Tavily search failed:`, e);
    }

    // Fallback to Serper
    try {
      const serperKey = process.env.SERPER_API_KEY;
      if (serperKey) {
        const serperRes = await fetch("https://google.serper.dev/search", {
          method: "POST",
          headers: {
            "X-API-KEY": serperKey,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ q })
        });

        if (serperRes.ok) {
          const data = await serperRes.json();
          if (data && data.organic && Array.isArray(data.organic)) {
            const results = data.organic.map((item: any) => ({
              title: item.title || '',
              url: item.link || '',
              description: item.snippet || ''
            }));
            return NextResponse.json({ results });
          }
        }
      }
    } catch (e) {
      console.warn(`Serper search failed:`, e);
    }

    return NextResponse.json({ results: [] });
  } catch (err: any) {
    return NextResponse.json({ results: [], error: String(err.message || err) }, { status: 500 });
  }
}
