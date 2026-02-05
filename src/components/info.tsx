import React from 'react';
import { Box, Typography, Divider, Grid, Link, Chip, Stack } from '@mui/material';
import { DataSetInfo, DataSetTranscriptsInfo, DatasetConfig } from '../config/types';

interface DatasetInfoDisplayProps {
  datasetInfo: DataSetInfo;
  datasetTranscriptsInfo: DataSetTranscriptsInfo;
  datasetGenePanelInfo: Record<string, string | number>;
  datasetConfig: DatasetConfig | null;
}

// -- Helpers --

const formatKey = (key: string): string => {
  return key
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
};

const formatNumber = (num: number): string => {
  return num.toLocaleString();
};

// -- Components --

const InfoRow: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <Grid container spacing={1} sx={{ mb: 0.5 }}>
    <Grid item xs={5}>
      <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
        {label}
      </Typography>
    </Grid>
    <Grid item xs={7}>
      <Typography variant="body2" color="text.primary" sx={{ wordBreak: 'break-word' }}>
        {value}
      </Typography>
    </Grid>
  </Grid>
);

const InfoSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <Box sx={{ mb: 3 }}>
    <Typography variant="subtitle2" sx={{
      fontWeight: 'bold',
      textTransform: 'uppercase',
      letterSpacing: '0.05em',
      color: 'primary.main',
      mb: 1
    }}>
      {title}
    </Typography>
    <Divider sx={{ mb: 1.5 }} />
    <Box>
      {children}
    </Box>
  </Box>
);

// -- Main Component --

export const DatasetInfoDisplay: React.FC<DatasetInfoDisplayProps> = ({
  datasetInfo,
  datasetTranscriptsInfo,
  datasetGenePanelInfo,
  datasetConfig
}) => {

  // Explicit allowlists (ordering affects display order)
  const cellInfoFields = [
    { key: 'version', label: 'Version', getValue: (d: DataSetInfo) => `${d.major_version}.${d.minor_version}` },
    { key: 'name', label: 'Name', getValue: (d: DataSetInfo) => d.name },
    { key: 'number_cells', label: 'Number of Cells', getValue: (d: DataSetInfo) => formatNumber(d.number_cells) },
    { key: 'spatial_units', label: 'Spatial Units', getValue: (d: DataSetInfo) => d.spatial_units },
  ];

  const transcriptInfoFields = [
    { key: 'version', label: 'Version', getValue: (d: DataSetTranscriptsInfo) => `${d.major_version}.${d.minor_version}` },
    { key: 'name', label: 'Name', getValue: (d: DataSetTranscriptsInfo) => d.name },
    { key: 'number_genes', label: 'Number of Unique Transcripts', getValue: (d: DataSetTranscriptsInfo) => formatNumber(d.number_genes) },
    { key: 'number_rnas', label: 'Total Transcripts', getValue: (d: DataSetTranscriptsInfo) => formatNumber(d.number_rnas) },
    { key: 'spatial_units', label: 'Spatial Units', getValue: (d: DataSetTranscriptsInfo) => d.spatial_units },
  ];

  return (
    <Box sx={{ p: 1 }}>

      {/* Dataset Config / Overview Section */}
      {datasetConfig && (
        <InfoSection title={datasetConfig.app_title || "Dataset Overview"}>
          {datasetConfig.description && (
            <Typography variant="body2" paragraph sx={{ fontStyle: 'italic', color: 'text.secondary' }}>
              {datasetConfig.description}
            </Typography>
          )}

          {datasetConfig.study_overview && (
            <Box sx={{ mb: 1 }}>
              <Link href={datasetConfig.study_overview} target="_blank" rel="noopener noreferrer" underline="hover">
                Study Overview ({datasetConfig.study_overview})
              </Link>
            </Box>
          )}

          {datasetConfig.authors && datasetConfig.authors.length > 0 && (
            <Box sx={{ mb: 1.5 }}>
              <Typography variant="caption" display="block" color="text.secondary" gutterBottom>
                Authors:
              </Typography>
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 0.5 }}>
                {datasetConfig.authors.map((author, i) => (
                  <Chip
                    key={i}
                    label={author.name}
                    component="a"
                    href={author.link}
                    target="_blank"
                    clickable
                    size="small"
                    variant="outlined"
                  />
                ))}
              </Stack>
            </Box>
          )}

          {datasetConfig.citation && (
            <InfoRow
              label="Citation"
              value={
                datasetConfig.citation_link ?
                  <Link href={datasetConfig.citation_link} target="_blank">{datasetConfig.citation}</Link> :
                  datasetConfig.citation
              }
            />
          )}

          {datasetConfig.contact_email && (
            <InfoRow label="Contact" value={<Link href={`mailto:${datasetConfig.contact_email}`}>{datasetConfig.contact_email}</Link>} />
          )}

          {datasetConfig.additional_links && datasetConfig.additional_links.length > 0 && (
            <Box sx={{ mt: 1 }}>
              <Typography variant="caption" display="block" color="text.secondary">
                Additional Links:
              </Typography>
              <Stack direction="column" spacing={0.5}>
                {datasetConfig.additional_links.map((link, i) => (
                  <Link key={i} href={link.url} target="_blank" rel="noopener noreferrer" variant="body2">
                    {link.label}
                  </Link>
                ))}
              </Stack>
            </Box>
          )}
        </InfoSection>
      )}

      {/* Gene Panel Info - Dynamic since keys are unknown/variable */}
      <InfoSection title="Gene Panel Info">
        {Object.entries(datasetGenePanelInfo).length > 0 ? (
          Object.entries(datasetGenePanelInfo).map(([key, value]) => (
            <InfoRow key={key} label={formatKey(key)} value={value} />
          ))
        ) : (
          <Typography variant="body2" color="text.secondary" fontStyle="italic">
            No gene panel info available
          </Typography>
        )}
      </InfoSection>

      {/* Cell Info */}
      <InfoSection title="Cell Info">
        {cellInfoFields.map(field => {
          const val = field.getValue(datasetInfo);
          if (val === undefined || val === null || val === '') return null;
          return <InfoRow key={field.key} label={field.label} value={val} />;
        })}
      </InfoSection>

      {/* Transcript Info */}
      <InfoSection title="Transcripts Info">
        {transcriptInfoFields.map(field => {
          const val = field.getValue(datasetTranscriptsInfo);
          if (val === undefined || val === null || val === '') return null;
          return <InfoRow key={field.key} label={field.label} value={val} />;
        })}
      </InfoSection>

    </Box>
  );
};

export default DatasetInfoDisplay;