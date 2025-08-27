import * as React from 'react';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import { Box, Typography } from '@mui/material';
import { Icon } from '@iconify/react';
import { ICON_HEIGHT } from '../config/constants';



export default function InfoDrawer() {
  const [open, setOpen] = React.useState(false);

  const toggleDrawer = (newOpen: boolean) => () => {
    setOpen(newOpen);
  };

  const DrawerContent = (
    <Box sx={{ width: '20vw', p:2}} role="presentation" onClick={toggleDrawer(false)}>
      <Typography component="span" variant="h5" sx={{ fontWeight: 'bold', mb: 1}}>
        Help section
      </Typography>
      <hr></hr>
      <Typography component="span" variant="body1">
        Some helpful text.
      </Typography>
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
      
      <Drawer open={open} onClose={toggleDrawer(false)} anchor='right'>
        {DrawerContent}
      </Drawer>
    </>
  );
}