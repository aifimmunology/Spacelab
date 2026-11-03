import type React from 'react';
import { Box, Typography, Divider, Grid } from '@mui/material';
import type { DataSetInfo, DataSetTranscriptsInfo } from '../config/types';
import { cascadeChildren, riseIn } from './motion';

interface DatasetInfoDisplayProps {
  datasetInfo: DataSetInfo;
  datasetTranscriptsInfo: DataSetTranscriptsInfo;
  datasetGenePanelInfo: Record<string, string | number>;
  cellsAvailable: boolean;
  transcriptsAvailable: boolean;
  // Platform for the selected tissue (from the tissue-set manifest); shown atop the tab.
  platform?: string;
  // Free-form label/value rows (from the tissue-set manifest); shown between
  // Platform and Gene Panel Info.
  sampleInfo?: { label: string; value: string }[];
}

// -- Helpers --

const formatKey = (key: string): string => {
  return key
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
};

// The SpatialData loader files its software version under this key of the gene panel
// record; it describes the store, not the panel, so it gets its own "Data" section.
const SPATIALDATA_VERSION_KEY = 'SpatialData';

const formatNumber = (num: number): string => {
  return num.toLocaleString();
};

// -- Components --

const InfoRow: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <Grid container spacing={1} sx={{ mb: 0.5 }}>
    <Grid size={5}>
      <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
    </Grid>
    <Grid size={7}>
      <Typography variant="body2" color="text.primary" sx={{ wordBreak: 'break-word' }}>
        {value}
      </Typography>
    </Grid>
  </Grid>
);

const InfoSection: React.FC<{ title: string; children: React.ReactNode }> = ({
  title,
  children,
}) => (
  <Box sx={{ mb: 3 }}>
    <Typography
      variant="subtitle2"
      sx={{
        fontWeight: 'bold',
        textTransform: 'uppercase',
        letterSpacing: '0.05em',
        color: 'primary.main',
        mb: 1,
      }}
    >
      {title}
    </Typography>
    <Divider sx={{ mb: 1.5 }} />
    <Box>{children}</Box>
  </Box>
);

// -- Main Component --

export const DatasetInfoDisplay: React.FC<DatasetInfoDisplayProps> = ({
  datasetInfo,
  datasetTranscriptsInfo,
  datasetGenePanelInfo,
  cellsAvailable,
  transcriptsAvailable,
  platform,
  sampleInfo,
}) => {
  // Explicit allowlists (ordering affects display order)
  const cellInfoFields = [
    {
      key: 'version',
      label: 'Version',
      getValue: (d: DataSetInfo) => `${d.major_version}.${d.minor_version}`,
    },
    { key: 'name', label: 'Name', getValue: (d: DataSetInfo) => d.name },
    {
      key: 'number_cells',
      label: 'Number of Cells',
      getValue: (d: DataSetInfo) => formatNumber(d.number_cells),
    },
    { key: 'spatial_units', label: 'Spatial Units', getValue: (d: DataSetInfo) => d.spatial_units },
  ];

  const transcriptInfoFields = [
    {
      key: 'version',
      label: 'Version',
      getValue: (d: DataSetTranscriptsInfo) => `${d.major_version}.${d.minor_version}`,
    },
    { key: 'name', label: 'Name', getValue: (d: DataSetTranscriptsInfo) => d.name },
    {
      key: 'number_genes',
      label: 'Number of Unique Transcripts',
      getValue: (d: DataSetTranscriptsInfo) => formatNumber(d.number_genes),
    },
    {
      key: 'number_rnas',
      label: 'Total Transcripts',
      getValue: (d: DataSetTranscriptsInfo) => formatNumber(d.number_rnas),
    },
    {
      key: 'spatial_units',
      label: 'Spatial Units',
      getValue: (d: DataSetTranscriptsInfo) => d.spatial_units,
    },
  ];

  const spatialDataVersion = datasetGenePanelInfo[SPATIALDATA_VERSION_KEY];
  const genePanelEntries = Object.entries(datasetGenePanelInfo).filter(
    ([key]) => key !== SPATIALDATA_VERSION_KEY,
  );

  return (
    <Box sx={{ p: 1, ...cascadeChildren(riseIn) }}>
      {/* Platform for the selected tissue, from the tissue-set manifest */}
      {platform && (
        <InfoSection title="Platform">
          <Typography variant="body2" color="text.primary">
            {platform}
          </Typography>
        </InfoSection>
      )}

      {/* Sample Info — free-form label/value rows from the tissue-set manifest */}
      {Array.isArray(sampleInfo) && sampleInfo.filter((i) => i?.label).length > 0 && (
        <InfoSection title="Sample Info">
          {sampleInfo
            .filter((info) => info?.label)
            .map((info, idx) => (
              <InfoRow key={`${info.label}-${idx}`} label={info.label} value={info.value} />
            ))}
        </InfoSection>
      )}

      {spatialDataVersion !== undefined && (
        <InfoSection title="Data">
          <InfoRow label="SpatialData Version" value={spatialDataVersion} />
        </InfoSection>
      )}

      {/* Gene Panel Info - Dynamic since keys are unknown/variable */}
      <InfoSection title="Gene Panel Info">
        {genePanelEntries.length > 0 ? (
          genePanelEntries.map(([key, value]) => (
            <InfoRow key={key} label={formatKey(key)} value={value} />
          ))
        ) : (
          <Typography variant="body2">No gene panel info available</Typography>
        )}
      </InfoSection>

      {/* Cell Info — hidden when the dataset has no cells/ group */}
      {cellsAvailable && (
        <InfoSection title="Cell Info">
          {cellInfoFields.map((field) => {
            const val = field.getValue(datasetInfo);
            if (val === undefined || val === null || val === '') return null;
            return <InfoRow key={field.key} label={field.label} value={val} />;
          })}
        </InfoSection>
      )}

      {/* Transcript Info — hidden when the dataset has no transcripts/ group */}
      {transcriptsAvailable && (
        <InfoSection title="Transcripts Info">
          {transcriptInfoFields.map((field) => {
            const val = field.getValue(datasetTranscriptsInfo);
            if (val === undefined || val === null || val === '') return null;
            return <InfoRow key={field.key} label={field.label} value={val} />;
          })}
        </InfoSection>
      )}
    </Box>
  );
};

export default DatasetInfoDisplay;
