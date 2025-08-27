import React from 'react';
import { Box, Typography } from '@mui/material';
import { DataSetInfo } from '../config/types';


interface DatasetInfoDisplayProps {
  datasetInfo: DataSetInfo;
}

export const DatasetInfoDisplay: React.FC<DatasetInfoDisplayProps> = ({ datasetInfo }) => {
  const formatKey = (key: string): string => {
    return key
      .split('_')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  };

  const formatValue = (key: string, value: any): string => {
    if (key === 'major_version' || key === 'minor_version') {
      return '';
    }
    
    if (Array.isArray(value)) {
      return value.join(', ');
    }
    
    if (key === 'number_cells' && typeof value === 'number') {
      return value.toLocaleString();
    }
    
    return String(value);
  };

  const renderSection = (key: string, value: any) => {
    if (key === 'minor_version') {
      return null;
    }
    
    let displayKey = formatKey(key);
    let displayValue = formatValue(key, value);
    
    if (key === 'major_version') {
      displayKey = 'Version';
      displayValue = `${value}.${datasetInfo.minor_version}`;
    }
    
    return (
      <Box key={key} sx={{ mb: 1 }}>
        <Typography component="span" variant="body1" sx={{ fontWeight: 'bold', mr: 1 }}>
          {displayKey}:
        </Typography>
        <Typography component="span" variant="body1">
          {displayValue}
        </Typography>
      </Box>
    );
  };

  return (
    <Box sx={{ p: 2, maxWidth: '600px' }}>
      {Object.entries(datasetInfo).map(([key, value]) => 
        renderSection(key, value)
      )}
    </Box>
  );
};

export default DatasetInfoDisplay;