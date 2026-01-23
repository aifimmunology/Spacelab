import React from 'react';
import { Box, Typography } from '@mui/material';
import { DataSetInfo, DataSetTranscriptsInfo} from '../config/types';


interface DatasetInfoDisplayProps {
  datasetInfo: DataSetInfo;
  datasetTranscriptsInfo: DataSetTranscriptsInfo;
  datasetGenePanelInfo: Record<string, string | number>; 
}

export const DatasetInfoDisplay: React.FC<DatasetInfoDisplayProps> = ({ datasetInfo, datasetTranscriptsInfo, datasetGenePanelInfo}) => {

  const valsToIgnore = ['Metrics Density X Count', 'Metrics Density Y Count', 'Metrics Density X Origin', 'Metrics Density Y Origin', 
  'Codeword Count', 'Codeword Gene Mapping', 'Codeword Gene Names', 'Coordinate Space', 'Data Format', 'Dataset Uuid', 'Fov Names', 
  'Gene Index Map', 'Gene Names', 'Metrics Density X Spacing', 'Metrics Density Y Spacing', 'Polygon Set Display Names', 'Polygon Set Names', 
  'Segmentation Methods'
    ];

  const formatKey = (key: string): string => {
    return key
      .split('_')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  };

  const formatValue = (key: string, value: string | number): string => {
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

  const renderSection = (key: string, value: string | number) => {
    if (key === 'minor_version') {
      return null;
    }
    let displayKey = formatKey(key);
    let displayValue = formatValue(key, value);
    
    if (key === 'major_version') {
      displayKey = 'Version';
      displayValue = `${value}.${datasetInfo.minor_version}`;
    }

    // gene info
    if (valsToIgnore.includes(displayKey)) {
      return null;
    }
    if (key === 'number_rnas' && typeof value === 'number') {
      displayKey = 'Number of Transcripts';
      displayValue = value.toLocaleString();
    }
    if (key === 'number_genes' && typeof value === 'number') {
      displayKey = 'Number of unique transcripts';
      displayValue = value.toLocaleString();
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
    <Box>
      {/* gene panel info */}
      <Typography component="span" variant="body1" sx={{ fontWeight: 'bold', mr: 1 }}>
        Gene panel info
      </Typography>
      <Box sx={{ p: 2, maxWidth: '600px' }}>
        {Object.entries(datasetGenePanelInfo).map(([key, value]) => 
          renderSection(key, value)
        )}
      </Box>

      {/* cell info */}
      <Typography component="span" variant="body1" sx={{ fontWeight: 'bold', mr: 1 }}>
        Cell info
      </Typography>
      <Box sx={{ p: 2, maxWidth: '600px' }}>
        {Object.entries(datasetInfo).map(([key, value]) => 
          renderSection(key, value)
        )}
      </Box>

      {/* transcript info */}
      <Typography component="span" variant="body1" sx={{ fontWeight: 'bold', mr: 1 }}>
        Transcripts info
      </Typography>
      <Box sx={{ p: 2, maxWidth: '600px' }}>
        {Object.entries(datasetTranscriptsInfo).map(([key, value]) => 
          renderSection(key, value)
        )}
      </Box>
    </Box>
  );
};

export default DatasetInfoDisplay;