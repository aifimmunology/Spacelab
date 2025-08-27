const DATA_DIR = '/Users/christian.lafrance/testing-grounds/spatial-data/TIS08726-001';

const express = require('express');

const app = express();
const PORT = 8000; 


app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

app.use(express.static(DATA_DIR, { dotfiles: 'allow' }));

app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});