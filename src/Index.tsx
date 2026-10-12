import { addCollection } from '@iconify/react';
import ReactDOM from 'react-dom/client';
import icons from './config/icons.json';
import './index.css';
import App from './App';

// Icons are bundled, so @iconify/react never fetches from api.iconify.design.
addCollection(icons);

const root = ReactDOM.createRoot(document.getElementById('root') as HTMLElement);
root.render(<App />);
