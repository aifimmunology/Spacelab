import { Box, Typography, } from '@mui/material';


export default function CustomLoadingCircle (props: {size:number, text: string}){
    return( 
    <Box sx={{display:'flex', alignItems:'center'}}>
    <Typography variant="body2"> {props.text} </Typography>
    <Box
        sx={{
        width: props.size,
        height: props.size,
        border: '2px solid #e0e0e0',
        borderTop: '2px solid #003957',
        borderRadius: '50%',
        mx: 0.5,
        animation: 'spin 1s linear infinite',
        '@keyframes spin': {
            '0%': { transform: 'rotate(0deg)' },
            '100%': { transform: 'rotate(360deg)' },
        },
        }}
    />
    </Box>)
}
