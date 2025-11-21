import * as React from 'react';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import { Box, Typography, Link} from '@mui/material';
import { Icon } from '@iconify/react';
import { ICON_HEIGHT, ICON_WIDTH} from '../config/constants';
import zIndex from '@mui/material/styles/zIndex';



export default function InfoDrawer() {
  const [open, setOpen] = React.useState(false);

  const toggleDrawer = (newOpen: boolean) => () => {
    setOpen(newOpen);
  };

  const DrawerContent = (
<Box sx={{ width: '20vw', p:2}} role="presentation" onClick={toggleDrawer(false)}>
  <Typography component="span" variant="h5" sx={{ fontWeight: 'bold', mb: 1}}>
    App Info
  </Typography>
  <hr></hr>
  <Typography component="span" variant="body1">
    Use the left sidebar to manipulate the data layers. The plot shows:
  </Typography>
  
  {/* Tissue Section */}
  <Box sx={{ mt: 2, mb: 2 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
      <Icon icon="material-symbols-light:image-outline" width={24} height={24} />
      <Typography component="span" variant="h6" sx={{ ml: 0, fontWeight: 'bold' }}>
        Tissue Image Layer
      </Typography>
    </Box>
    <Typography component="span" variant="body1" sx={{ ml: 0 }}>
      The base layer consists of a multi-channel tissue image. Use the Tissue Image Layer controls to toggle 
      channel visibility and set contrast limits.
    </Typography>
  </Box>
  
  {/* Cell Polygons Section */}
  <Box sx={{ mb: 2 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
      <Icon icon="material-symbols-light:scatter-plot-outline" width={24} height={24} />
      <Typography component="span" variant="h6" sx={{ ml: 1, fontWeight: 'bold' }}>
        Cells Layer
      </Typography>
    </Box>
    <Typography component="span" variant="body1" sx={{ ml: 0 }}>
      Algorithmically-determined polygons representing cell boundaries are overlaid on top of the tissue image layer. 
      Use the cells layer controls to make changes to the polygons.
    </Typography>
  </Box>
  
  {/* Transcripts Section */}
  <Box sx={{ mb: 2 }}>
    <Box sx={{ display: 'flex', alignItems: 'center', mb: 0 }}>
      <Icon icon="ph:dna-light" width={24} height={24} />
      <Typography component="span" variant="h6" sx={{ ml: 1, fontWeight: 'bold' }}>
        Transcripts Layer
      </Typography>
    </Box>
    <Typography component="span" variant="body1" sx={{ ml: 0 }}>
      Transcripts are plotted on the top layer as either individual points or as a density map. 
      Use the transcript layer controls to make changes to the transcripts.
    </Typography>
  </Box>

  {/*add support button at bottom*/}
  <Box sx={{ position: 'absolute', bottom: 16, left: 16 }}>
      <Link
        href="https://explore.allenimmunology.org/contact"
        target="_blank"
        underline="none"
        color="inherit"
        sx={{ display: 'flex', alignItems: 'center' }}
      >
        Support
        <Icon icon="akar-icons:link-out" height={15} style={{marginLeft:3}} />
      </Link>
  </Box>
</Box>
  );

  return (
    <>
      <IconButton 
        sx={{ color: 'white' }}
        onClick={toggleDrawer(true)}
      >
        <Icon icon="material-symbols-light:help-outline" height={ICON_HEIGHT} />
      </IconButton>
      
      <Drawer open={open} onClose={toggleDrawer(false)} anchor='right' style={{zIndex:9999}}>
        {DrawerContent}
      </Drawer>
    </>
  );
}