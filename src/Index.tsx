import { addCollection } from '@iconify/react';
import ReactDOM from 'react-dom/client';
import icons from './config/icons.json';
import './index.css';
import App from './App';

// Icons are bundled, so @iconify/react never fetches from api.iconify.design.
addCollection(icons);

// Dev only: React's dev build records a performance.measure per component render, with a
// prop diff that walks the big typed arrays passed as props (UMAP colors, coordinates), and
// the browser retains every entry. Left alone this grows the tab by GBs over a session.
if (import.meta.env.DEV) {
  const id = setInterval(() => performance.clearMeasures(), 1000);
  import.meta.hot?.dispose(() => clearInterval(id));
}

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(<App />);
