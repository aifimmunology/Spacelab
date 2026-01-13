# Deck.gl app POC

### Just some notes on how the app was initially set up to remind me

Create project       
`npx create-react-app deck-app --template typescript`      

`cd deck-app`       

Install Material UI        
`npm install @mui/material @emotion/react @emotion/styled`       

Open `src/App.tsx` and replace it with the following:         
```
import React, { useState } from 'react';
import { Container, Typography, FormControl, InputLabel, Select, MenuItem } from '@mui/material';

const App: React.FC = () => {
  // Declare selectedFruit state
  const [selectedFruit, setSelectedFruit] = useState<string>('');

  // Handle dropdown selection
  const handleChange = (event: React.ChangeEvent<{ value: unknown }>) => {
    setSelectedFruit(event.target.value as string);
  };

  return (
    <Container maxWidth="sm" sx={{ mt: 5 }}>
      <Typography variant="h4" gutterBottom>
        Fruit Selector
      </Typography>

      <FormControl fullWidth>
        <InputLabel id="fruit-label">Select a fruit</InputLabel>
        <Select
          labelId="fruit-label"
          id="fruit-select"
          value={selectedFruit}
          label="Select a fruit"
          onChange={handleChange}
        >
          <MenuItem value="apple">Apple</MenuItem>
          <MenuItem value="banana">Banana</MenuItem>
          <MenuItem value="orange">Orange</MenuItem>
        </Select>
      </FormControl>

      <Typography variant="body1" sx={{ mt: 3 }}>
        {selectedFruit ? `You selected: ${selectedFruit}` : 'No fruit selected.'}
      </Typography>
    </Container>
  );
};

export default App;
```

 
`npm install`      

`npm install react-scripts@5.0.1`

Run the app.    
`npm start`      
 

 If this fails, try clean reset:

 ```
rm -rf node_modules package-lock.json
npm install
npm start
```

## Install other packages
`npm install deck.gl @deck.gl/react @deck.gl/core`
`npm install zarrita @zarrita/storage`
`npm install @loaders.gl/core @loaders.gl/las`
`npm install @hms-dbmi/viv`
`npm install deck.gl @luma.gl/core`
`npm install jsfive`
`npm install express cors`
`npm install @mui/icons-material`
`npm install @iconify/react`
`npm install @hms-dbmi/viv`
`npm install deck.gl @luma.gl/core`
`npm install file-saver`
`npm install --save-dev @types/file-saver`
`npm install lodash`
`npm i --save-dev @types/lodash`

#### For converting ome-tiff:



## Notes on package contents
```
deck-app/
├── node_modules/           ← All installed dependencies
├── public/
│   ├── index.html          ← HTML shell (React injects into this)
│   └── ...                 ← Static assets
├── src/
│   ├── App.tsx             ← Your main React component
│   ├── index.tsx           ← App entry point; renders App
│   ├── react-app-env.d.ts  ← Global TypeScript declarations for React
│   ├── App.css             ← Styles for App component
│   ├── index.css           ← Global styles
│   └── ...                 ← Additional components/files
├── package.json            ← Project config, scripts, dependencies
├── tsconfig.json           ← TypeScript compiler settings
├── package-lock.json       ← Exact versions of installed packages
└── README.md               ← Basic instructions and info
```

For a larger app, might be structured like:
```
deck-app/
├── public/
│   └── index.html
├── src/
│   ├── components/           ← Reusable UI pieces (buttons, dropdowns, etc.)
│   │   ├── FruitSelect.tsx   ← MUI dropdown component
│   │   └── Header.tsx        ← Reusable header component
│   ├── pages/                ← Page-level views (routes)
│   │   └── HomePage.tsx      ← Main screen/page
│   ├── types/                ← Shared TypeScript types/interfaces
│   │   └── Fruit.ts          ← `type Fruit = 'apple' | 'banana' | 'orange'`
│   ├── utils/                ← Helpers, utilities, formatters
│   │   └── fruitUtils.ts     ← Example: `capitalizeFruitName()`
│   ├── App.tsx               ← App layout and routing
│   ├── index.tsx             ← Entry point
│   ├── theme.ts              ← (Optional) custom MUI theme
│   └── index.css
├── tsconfig.json
├── package.json
└── README.md
```




#### 📂 public/ — Static Assets
`index.html`
- This is the HTML file that your React app injects into.
- React replaces the `<div id="root"></div>` with your entire app.
- You rarely touch this unless you're adding meta tags, favicons, fonts, etc.


#### 📂 src/ — Your Actual App Code
`index.tsx`

```
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

const root = ReactDOM.createRoot(document.getElementById('root')!);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

- This is the entry point to your app.
- It renders the App component inside the HTML #root div.
- React.StrictMode is a dev-only tool that helps catch common issues.
- `!` is a non-null assertion for TypeScript (document.getElementById('root')! means "I promise this exists").


`App.tsx`
- This is your main React component — where you’re writing your actual UI.
- You can split this into smaller components later.
- In your case, this contains the Material UI dropdown and state logic.


`index.css` 
- is applied globally.    

`App.css` 
- usually styles things specific to the App component.
- If you’re using MUI, these may become less important since MUI components are pre-styled.

`react-app-env.d.ts` 
- Automatically generated by Create React App with TypeScript.
- It includes types for JSX, React, and other environment globals.
- You don’t modify it.


`package.json`
- Describes your project: name, version, dependencies, scripts.
- Key sections:
    - "dependencies": runtime libraries like React, MUI, etc.
    - "devDependencies": (not always shown) used for tools like TypeScript, linters.
    - "scripts":
        ```
        "start": "react-scripts start",
        "build": "react-scripts build",
        "test": "react-scripts test"
        ```
    - These are the commands you run with npm start, npm run build, etc.


`package-lock.json`
- Locks the exact versions of every installed package.
- Automatically generated by npm.
- Ensures consistent installs across machines.

`tsconfig.json`
- Configures TypeScript compiler options.
- Controls how strict it is, what features are allowed, etc.
- Example (You rarely edit this at first, but it becomes important as your app grows):
    ```
    {
    "compilerOptions": {
        "target": "ES5",
        "jsx": "react-jsx",
        "strict": true,
        "moduleResolution": "node",
        "esModuleInterop": true
    }
    }
    ```





    ## Using Viv

    ```
      return new viv.MultiscaleImageLayer({
        // `bitmask` is used by the AbstractSpatialOrScatterplot
        // https://github.com/vitessce/vitessce/pull/927/files#diff-9cab35a2ca0c5b6d9754b177810d25079a30ca91efa062d5795181360bc3ff2cR111
        id: `bitmask-layer-${layerDef.index}-${i}`,
        channelsVisible: layerProps.visibilities,
        opacity: layerProps.opacity,
        modelMatrix,
        hoveredCell: Number(this.props.cellHighlight),
        renderSubLayers: renderSubBitmaskLayers,
        loader: data,
        selections,
        // For some reason, deck.gl doesn't recognize the prop diffing
        // unless these are separated out.  I don't think it's a bug, just
        // has to do with the fact that we don't have it in the `defaultProps`,
        // could be wrong though.
        cellColorData: this.color.data,
        cellTexHeight: this.color.height,
        cellTexWidth: this.color.width,
        excludeBackground: true,
        onViewportLoad: layerProps.callback,
        colorScaleLo: geneExpressionColormapRange[0],
        colorScaleHi: geneExpressionColormapRange[1],
        isExpressionMode: cellColorEncoding === 'geneSelection',
        colormap: geneExpressionColormap,
        expressionData: this.expression.data,
        // There is no onHover here,
        // see the onHover method of AbstractSpatialOrScatterplot.
      });
    ```