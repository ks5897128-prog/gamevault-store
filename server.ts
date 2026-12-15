import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your Gemini API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('GEMINI_API_KEY is not configured')) {
    return { status: 400, message: msg };
  }
  if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
    return {
      status: 403,
      message: 'Gemini API key is invalid or unauthorized. Please verify GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Please wait a moment and try again.',
    };
  }
  return { status: 500, message: msg || 'Failed to reach Gemini API.' };
}

interface CatalogSummaryInput {
  id: string;
  title: string;
  genre: string;
  platform: string;
  salePriceInr: number;
  stockStatus: string;
  systemRequirements: string;
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Storefront Game Finder endpoint
  app.post('/api/ai/recommend', async (req: Request, res: Response) => {
    try {
      const rawPrompt = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      const rawGames = Array.isArray(req.body?.games) ? req.body.games : [];

      if (rawPrompt.length < 2 || rawPrompt.length > 300) {
        res.status(400).json({ error: 'Please enter a search question between 2 and 300 characters.' });
        return;
      }
      if (rawGames.length === 0) {
        res.status(400).json({ error: 'Catalog is empty.' });
        return;
      }

      const catalog: CatalogSummaryInput[] = rawGames.slice(0, 150).map((g: Record<string, unknown>) => ({
        id: String(g.id ?? '').slice(0, 128),
        title: String(g.title ?? '').slice(0, 120),
        genre: String(g.genre ?? '').slice(0, 40),
        platform: String(g.platform ?? '').slice(0, 60),
        salePriceInr: Number(g.salePriceInr) || 0,
        stockStatus: String(g.stockStatus ?? 'in_stock').slice(0, 24),
        systemRequirements: String(g.systemRequirements ?? '').slice(0, 200),
      }));

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `User request: "${rawPrompt}"\n\nAvailable store catalog JSON:\n${JSON.stringify(catalog)}`,
        config: {
          systemInstruction:
            'You are a concise game store assistant for GameVault (INR digital PC game store). Recommend up to 3 best matching games strictly from the provided catalog JSON. Match budget (INR), PC specs, or genre preferences. Reply in the same language style as the user (Hindi/Hinglish or English) with a short 1-2 sentence explanation.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: {
                type: Type.STRING,
                description: 'Brief 1-2 sentence recommendation note matching user language.',
              },
              recommendedIds: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Up to 3 matching game IDs from the provided catalog.',
              },
            },
            required: ['summary', 'recommendedIds'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        summary?: string;
        recommendedIds?: string[];
      };

      const validIds = new Set(catalog.map((c) => c.id));
      const ids = Array.isArray(parsed.recommendedIds)
        ? parsed.recommendedIds.filter((id) => typeof id === 'string' && validIds.has(id)).slice(0, 3)
        : [];

      res.json({
        summary: typeof parsed.summary === 'string' ? parsed.summary : 'Here are the top matches from our catalog.',
        recommendedIds: ids,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Admin Auto-Fill Description & PC Specs endpoint
  app.post('/api/ai/generate-game-copy', async (req: Request, res: Response) => {
    try {
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : '';
      const genre = typeof req.body?.genre === 'string' ? req.body.genre.trim().slice(0, 40) : 'Action';
      const edition = typeof req.body?.edition === 'string' ? req.body.edition.trim().slice(0, 80) : 'Standard Edition';

      if (title.length < 2) {
        res.status(400).json({ error: 'Enter a game title first before generating details.' });
        return;
      }

      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Generate storefront listing details for the PC game "${title}" (Genre: ${genre}, Edition: ${edition}).`,
        config: {
          systemInstruction:
            'Write accurate, concise PC storefront copy. Keep description under 240 characters, systemRequirements in a single compact line (OS · CPU · RAM · GPU · Storage), and discountTag under 18 characters (e.g. "Hot Drop" or "Top Rated").',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              description: { type: Type.STRING },
              systemRequirements: { type: Type.STRING },
              discountTag: { type: Type.STRING },
            },
            required: ['description', 'systemRequirements', 'discountTag'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim()) as {
        description?: string;
        systemRequirements?: string;
        discountTag?: string;
      };

      res.json({
        description: String(parsed.description ?? '').slice(0, 1000),
        systemRequirements: String(parsed.systemRequirements ?? '').slice(0, 400),
        discountTag: String(parsed.discountTag ?? '').slice(0, 40),
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GameVault server running on http://0.0.0.0:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
