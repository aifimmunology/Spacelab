import express from 'express';
import path from 'path';

const DATA_DIR = process.env.DATA_DIR || path.join(process.env.HOME || '', 'dev/spatial-app-test-data');
const PORT = parseInt(process.env.PORT || '8000', 10);

const app = express();

// CORS middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Range');
  res.header('Access-Control-Expose-Headers', 'Content-Length, Content-Range');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Static file serving with proper content types
app.use(express.static(DATA_DIR, {
  dotfiles: 'allow',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.zarray') || filePath.endsWith('.zattrs')) {
      res.setHeader('Content-Type', 'application/json');
    }
  }
}));

app.listen(PORT, () => {
  console.log(`Data server at http://localhost:${PORT}`);
  console.log(`Serving from: ${DATA_DIR}`);
});
