import logging
import os
import json
import subprocess
import hisepy as hp
import pandas as pd
import  shutil
import zipfile
from pathlib import Path

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger(__name__)

XENIUM_OUTPUT_UUIDS = [
    "92f738e6-901c-42d9-8be7-5ac4703651ee", # additional imaging - TIS10741-001-001 
    "1604e953-1e64-4367-84c7-d683f68f2066" # no additional imaging - TIS02795-002-014 
    ]
TIS_ID_ADD_IM = 'TIS10741-001-001' # the tissue with additional imaging
TISSUE_IDS = ['TIS10741-001-001', 'TIS02795-002-014']
ANNDATA_UUID = "23660d41-831f-497e-9078-7f71cb266d84" # assembled ANNDATA_UUID
OUT_PATH = '/home/workspace/temp/spatial-end-to-end-test'
ACCOUNT_GUID = '219b3400-2a33-483a-a457-d5272e41d7db'
GCS_BASE = '/home/workspace/input/2141979726/LN_Aging'
BUILD_MANIFEST = '/home/workspace/spatial-data-explorer/batch_pipeline/build_manifest.py'
RUN_PIPELINE_PATH = '/home/workspace/spatial-data-explorer/batch_pipeline/run_pipeline.py'

def validate_account():
    '''Checks if the current account is AIFI Internal. All the needed data are in the
       AIFI Internal account so fail early if not there. 
       AIFI Internal: 'accountGuid': '219b3400-2a33-483a-a457-d5272e41d7db'''
    res = hp.get_study_spaces()
    if len(res) == 0:
        # this account definitely has study spaces
        return False
    if res[0]['accountGuid'] == ACCOUNT_GUID:
        return True
    return False


def cache_anndata() -> str:
    '''Cache object, copy to out dir and return path'''
    cache_path = hp.cache_files([ANNDATA_UUID])[0]
    filename = cache_path.split('/')[-1]

    assert filename.endswith('h5ad'), f'Unable to parse path for h5ad at -1 position: {cache_path}'
    shutil.copy2(cache_path, OUT_PATH) 

    return os.path.join(OUT_PATH, filename)


def cache_xenium_data() -> str:
    '''Cache xenium-ranger-output tars from HISE, return paths'''
    return hp.cache_files(XENIUM_OUTPUT_UUIDS)


def generate_batch_ledger() -> str:
    '''Generate batch-ledger.csv which is required by the pipeline'''
    descriptors_res = hp.get_file_descriptors(
        query_dict={'fileType': ['xenium-ranger-output'], 'batchID':TISSUE_IDS}
    )
    df = descriptors_res['descriptors']

    out_path = os.path.join(OUT_PATH, 'batch-ledger.csv')
    df.to_csv(out_path)
    logger.info("Wrote batch ledger (%d rows) to %s", len(df), out_path)
    return out_path


def get_alignment_files() -> str:
    '''Get the alignment files for tissue with additional imaging'''
    # gather imaging data
    df=hp.list_files_in_project_folder('LN_Aging')

    df_subset = df[df['name'].str.contains('alignment')]
    df_subset = df_subset[df_subset['name'].str.contains('TIS')]

    # find alignment file id for this tis
    mask = df_subset['name'].str.contains(TIS_ID_ADD_IM, na=False)
    alignment_uuid = df_subset.loc[mask, 'id'].tolist()

    logger.info("Caching %d alignment file(s) for %s", len(alignment_uuid), TIS_ID_ADD_IM)
    download_result = hp.cache_files(alignment_uuid)

    out_path = os.path.join(OUT_PATH, 'alignment_matrix')
    Path(out_path).mkdir(parents=True, exist_ok=True)

    for i in download_result:
        if i.endswith('.zip'):
            folder_name = os.path.splitext(os.path.basename(i))[0]
            extract_path = os.path.join(out_path, folder_name)
            with zipfile.ZipFile(i, 'r') as zip_ref:
                zip_ref.extractall(extract_path)
        else:
            shutil.copy2(i, out_path)

    return out_path


def get_additional_tiff_images() -> str:
    '''Get additional post-Xenium tif images'''
    out_path = os.path.join(OUT_PATH, 'ome_tif')
    Path(out_path).mkdir(parents=True, exist_ok=True)

    mask = df_subset['name'].str.contains(TIS_ID_ADD_IM, na=False)
    tiff_uuids = df_subset.loc[mask, 'id'].tolist()

    logger.info("Caching %d additional TIFF(s) for %s", len(tiff_uuids), TIS_ID_ADD_IM)
    paths = hp.cache_files(tiff_uuids)

    for i in paths:
        shutil.copy2(i, out_path)

    return out_path


def generate_processing_manifest(anndata_path: str, batch_ledger_path: str, 
                                 alignment_files_path: str, additional_tiff_path: str) -> str:
    '''Generate processing_manifest.json and return path'''
    out_path =  os.path.join(OUT_PATH, "processing_manifest.json")

    command = [
        "python",
        BUILD_MANIFEST,
        "--anndata", anndata_path,
        "--ledger", batch_ledger_path,
        "--gcs-base", GCS_BASE,
        "--additional-imaging", additional_tiff_path,
        "--alignment-matrix", alignment_files_path,
        "--output", out_path]

    # Run the command
    result = subprocess.run(command, capture_output=True, text=True)
    logger.info(result.stdout)
    if result.returncode != 0:
        logger.error(f"Error: {result.stderr}")
    return out_path


def run_pipeline(anndata: str) -> str:
    '''Runs data conversion pipeline and return path to data.'''
    
    logger.info('Running data conversion pipeline for batch run...')

    # dry run test to fail fast
    command = ['python', RUN_PIPELINE_PATH, '--dry-run', 
               f'--data-root', OUT_PATH, '--anndata', anndata]

    result = subprocess.run(command, capture_output=True, text=True)
    logger.info(result.stdout)
    if result.returncode != 0:
        logger.error(f"Error: {result.stderr}")
    
    # run full commnd 
    full_cmd = ['python', RUN_PIPELINE_PATH, f'--data-root', OUT_PATH, '--anndata', anndata]

    result = subprocess.run(full_cmd, capture_output=True, text=True)
    logger.info(result.stdout)
    if result.returncode != 0:
        logger.error(f"Error: {result.stderr}")

    return os.path.join(OUT_PATH, 'data_app_ready')


def check_pipeline_run(path):
    '''Shallow check for successful data conversion'''
    # path is X_app_ready/
   
    # validate configs
    try:
        with open(os.join.path(path, 'tissue-set-manifest.json')) as j:
            manifest = json.loads(j)
    except json.JSONDecodeError:
        logger.error('tissue-set-manifest.json is not valid JSON.')

    for k in manifest.keys():
        zarr_files = os.listdir(os.path.join(path, f'{k}-spatial-viz.zarr'))
        if manifest['filterableMetadata']['platform'] in ['Xenium', 'Atera']:
            assert 'transcripts' in zarr_files, f'transcripts zarr missing for {k}.'
            assert 'cells' in zarr_files, f'cells zarr missing for {k}.'
            assert '0' in zarr_files, f'OME-ZARR top level `0` zarr missing for {k}.'
            assert 'thumbnail.png' in zarr_files, f'thumbnail.png zarr missing for {k}.'
            logger.info(f'{k} format looks good!')

def main():

    if not validate_account():
        raise Exception('You must be in the AIFI Internal account to run this script.')

    Path(OUT_PATH).mkdir(parents=True, exist_ok=True)

    # grab the data needed for the pipeline
    logger.info("Caching AnnData and Xenium outputs from HISE")
    anndata_path = cache_anndata()
    xenium_tar_paths = cache_xenium_data()
    batch_ledger_path = generate_batch_ledger()
    alignment_files_path = get_alignment_files()
    additional_tiff_path = get_alignment_files()

    logger.info("Building processing manifest")
    processing_manifest = generate_processing_manifest(
        anndata_path, batch_ledger_path, alignment_files_path, additional_tiff_path
    )

    logger.info("Done: %s", processing_manifest)

    logger.info("Running pipeline...")
    path = run_pipeline(anndata_path)
    check_pipeline_run(path)

    logger.info('Running upload_files...')
    
if __name__ == '__main__':
    main()


