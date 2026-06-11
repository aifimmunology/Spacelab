import React from 'react';
import { Container, Typography } from '@mui/material';
import SimpleDeck from './components/DeckLayers';

const App: React.FC = () => {
  return (
    <Container 
      disableGutters 
      maxWidth={false}
      sx={{ 
        padding: 0, 
        margin: 0,
        width: '100vw',
        height: '100vh',
        backgroundColor: 'black',
      }}
    >
      <SimpleDeck />
    </Container>
  );
};

export default App;