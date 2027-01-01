let cachedApp = null;
let loadError = null;

export default async function handler(req, res) {
  if (!cachedApp && !loadError) {
    try {
      const mod = await import('../server/index.js');
      cachedApp = mod.default;
    } catch (err) {
      loadError = err;
      console.error('Orbit serverless bootstrap error:', err);
    }
  }

  if (loadError) {
    return res.status(500).json({
      error: loadError.message || 'Serverless initialization failed',
      nodeVersion: process.version,
      vercel: Boolean(process.env.VERCEL),
    });
  }

  return cachedApp(req, res);
}
