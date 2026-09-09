import logging
import os
import json
import time
from datetime import datetime
import subprocess
import hisepy as hp
import  shutil
import zipfile
from pathlib import Path
import argparse

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
logger = logging.getLogger(__name__)

TIMEOUT = 10800 # 10800 = 3hrs
REPO_PATH = '/home/workspace/spatial-data-explorer'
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
STUDY_SPACE_UUID = 'fe996054-0efd-47f6-82c1-bae76149a7f8'

DEPLOY_TEST_UUIDS = ['e6287d47-c4ec-4768-8f8a-9bbef6112e66', '11cf7f87-6009-43e7-a1a9-3b1ef682ea4d', '73240017-200e-40bf-b453-e2fefa65048a', '54cb4dfd-6d41-4351-8841-489a8d323493']
STRESS_TEST_UUIDS = ['10ba72d9-90e8-4f04-9996-f01ddf0e03a9','d3d69926-fa80-4530-87be-51334dea516e','cd9893b6-0597-43c2-a510-1040a5d564e3']

def get_git_info(path: str) -> dict:
    """Fetches the current Git branch and commit hash for deployment reproducibility.

    This function executes shell commands to retrieve the active branch name
    and the short 7-character commit hash, combining them into a version string.

    Args:
        path (str): The file system path to the Git repository.
    Returns:
        dict: A dictionary containing the 'branch' and 'commit' keys with their respective values

    Raises:
        subprocess.CalledProcessError: If the Git commands fail to execute properly
            (e.g., if the directory is not a valid Git repository).
        FileNotFoundError: If the 'git' executable is not installed or not found
            in the system's PATH.
    """
    commit_short_hash = (
        subprocess.check_output(["git", "rev-parse", "--short", "HEAD"], cwd=path)
        .decode("ascii")
        .strip()
    )
    branch_name = (
        subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=path)
        .decode("utf-8")
        .strip()
    )
    return {"branch": branch_name, "commit": commit_short_hash}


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
    
    df=hp.list_files_in_project_folder('LN_Aging')
    df_subset = df[df['name'].str.contains('tif')]
    df_subset = df_subset[df_subset['name'].str.contains('TIS')]
    df_subset = df_subset[~df_subset['name'].str.contains('cycle')]
    df_subset = df_subset[~df_subset['name'].str.contains('mor')]
    df_subset = df_subset[~df_subset['name'].str.contains('backg')]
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
               '--data-root', OUT_PATH, '--anndata', anndata]

    result = subprocess.run(command, capture_output=True, text=True)
    logger.info(result.stdout)
    if result.returncode != 0:
        logger.error(f"Error: {result.stderr}")
    
    # run full commnd 
    full_cmd = ['python', RUN_PIPELINE_PATH, '--data-root', OUT_PATH, '--anndata', anndata]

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
        with open(os.path.join(path, 'tissue-set-manifest.json')) as j:
            manifest = json.load(j)
    except json.JSONDecodeError:
        logger.error('tissue-set-manifest.json is not valid JSON.')

    for k in manifest.keys():
        zarr_files = os.listdir(os.path.join(path, f'{k}-spatial-viz.zarr'))
        if manifest[k]['filterableMetadata']['platform'] in ['Xenium', 'Atera']:
            assert 'transcripts' in zarr_files, f'transcripts zarr missing for {k}.'
            assert 'cells' in zarr_files, f'cells zarr missing for {k}.'
            assert '0' in zarr_files, f'OME-ZARR top level `0` zarr missing for {k}.'
            assert 'thumbnail.png' in zarr_files, f'thumbnail.png zarr missing for {k}.'
            logger.info(f'{k} format looks good!')


def generate_title(suffix: str) -> str:
    '''generate a title for app and uploaded data based on git info'''
    git_info = get_git_info(REPO_PATH)
    branch = git_info['branch']
    commit = git_info['commit']    
    now = datetime.now()
    ts = now.isoformat()

    title =  f'End-to-end spatial app test (branch: {branch} | commit: {commit}) ts:{ts} -- {suffix}'

    return title


def run_upload_files(path: str, title: str) -> tuple[list[str] | str]:
    '''Run hisepy upload_files and return list of uuids and title containing git info'''
    files = [os.path.join(path, i) for i in os.listdir(path) if 'ipynb' not in i]
    response = hp.upload_files(
        files=files, 
        input_file_ids=[ANNDATA_UUID], 
        study_space_id=STUDY_SPACE_UUID, 
         title=title,  
         destination=f"spatial-e2e-testing/{title.replace(' ', '-')}",
         use_fast_mode=True
    )
    return response['FileIds']


def poll_upload_files(uuids: list[str]) -> list[str]:
    '''periodically call cache_files and return paths when successful.'''
    t0 = time.time()
    t1 = time.time()
    elapsed = t1 - t0
    while elapsed < TIMEOUT:
        time.sleep(10*60)
        logger.info(uuids)
        res = hp.cache_files(uuids)
        if len(res) < len(uuids):
            logger.info(f'{elapsed}/{TIMEOUT}: Files not ready. Retrying in 10 minites.')
            continue
        return res


def stage_app_dir() -> str:
    '''Copy the app source into a home/workspace/ staging tree for HISE.

    The repo used to keep the app under home/workspace/; it now uses a standard
    root layout (src/, public/, index.html at the repo root). The HISE deckgl
    template still receives one self-contained application directory, so stage
    the app files into a temp dir shaped like the old layout.

    Template behavior (confirmed from a Cloud Build log, 2026-08-26):
    - it injects its OWN tsconfig/vite.config/server.js/Dockerfile and merges
      ONLY the `dependencies` section of the uploaded package.json into its own
      (merge_dependencies.js) — devDependencies and `overrides` are dropped
    - its tsconfig compiles everything under src/, so test files must not ship
    Therefore the staged package.json re-adds the @types packages tsc needs as
    plain dependencies, and re-expresses the repo's deck.gl `overrides` pins as
    direct dependencies (otherwise viv's loose ^9.1.0 peer ranges can float
    @deck.gl/mesh-layers to an incompatible 9.3.x on the template's fresh
    install — the known `phongMaterial` vite-build breakage).
    '''
    staging_root = os.path.join(OUT_PATH, 'deploy_staging')
    app_dir = os.path.join(staging_root, 'home/workspace')
    if os.path.exists(staging_root):
        shutil.rmtree(staging_root)
    os.makedirs(app_dir)
    shutil.copytree(
        os.path.join(REPO_PATH, 'src'),
        os.path.join(app_dir, 'src'),
        ignore=shutil.ignore_patterns('*.test.ts', '*.test.tsx', '*.spec.ts', '*.spec.tsx'),
    )
    shutil.copytree(os.path.join(REPO_PATH, 'public'), os.path.join(app_dir, 'public'))
    shutil.copy2(os.path.join(REPO_PATH, 'index.html'), app_dir)

    # The managed deckgl template replaces this repo's Express server, so it
    # cannot inherit the same-origin /api gateway. Publish an explicit runtime
    # route only when the platform ingress has provisioned it on the app's
    # authenticated origin. With no route, the UI fails closed and hides Ask.
    assistant_api_url = os.environ.get('SPATIAL_ASSISTANT_API_URL', '').strip()
    if assistant_api_url and (
        not assistant_api_url.startswith('/')
        or assistant_api_url.startswith('//')
        or any(character in assistant_api_url for character in ('\\', '?', '#', '\r', '\n'))
    ):
        raise ValueError('SPATIAL_ASSISTANT_API_URL must be a same-origin path without URL delimiters')
    with open(os.path.join(app_dir, 'public', 'spatial-assistant-config.json'), 'w') as f:
        json.dump({
            'schemaVersion': 1,
            'enabled': bool(assistant_api_url),
            'apiBaseUrl': assistant_api_url,
        }, f, indent=2)
        f.write('\n')

    with open(os.path.join(REPO_PATH, 'package.json')) as f:
        pkg = json.load(f)
    deps = dict(pkg['dependencies'])
    # deck.gl subtree pins (see `overrides` in the repo package.json)
    deps.update(pkg.get('overrides', {}))
    # type packages the template's tsc pass needs (it discards devDependencies)
    for name in ('typescript', '@types/react', '@types/react-dom', '@types/node',
                 '@types/file-saver'):
        if name in pkg.get('devDependencies', {}):
            deps[name] = pkg['devDependencies'][name]
    with open(os.path.join(app_dir, 'package.json'), 'w') as f:
        json.dump({'dependencies': deps}, f, indent=2)
        f.write('\n')
    return app_dir


def deploy_app(title: str, uuids: list[str]) -> str:
    '''Deploy the app'''
    app_dir = stage_app_dir()
    resp = hp.save_visualization_app(
        study_space_id=STUDY_SPACE_UUID,
        application_files=[],
        title=title,
        application_dirs=[app_dir + '/'],
        png_image=os.path.join(REPO_PATH, 'docs/images/multi-tissue-page.png'),
        data_mount_path='fountain_of_data',
        data_source_file_ids=uuids,
        build_template_name='deckgl',
    )
    return resp


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--deploy-only", action="store_true", help='Use existint data to deploy test app, skipping processing')
    ap.add_argument("--stress-test", action="store_true", help='Deploy test app with large data set for stress testing.')
    args = ap.parse_args()

    if not validate_account():
        raise Exception('You must be in the AIFI Internal account to run this script.')

    if args.stress_test:
        hp.cache_files(STRESS_TEST_UUIDS)
        logger.info('Deploying app!!!')
        title = generate_title('deploy-only-stress-test')
        resp = deploy_app(title, STRESS_TEST_UUIDS)
        logger.info(resp)
        return

    if args.deploy_only:
        hp.cache_files(DEPLOY_TEST_UUIDS)
        logger.info('Deploying app!!!')
        title = generate_title('deploy-only')
        resp = deploy_app(title, DEPLOY_TEST_UUIDS)
        logger.info(resp)
        return

    Path(OUT_PATH).mkdir(parents=True, exist_ok=True)

    # grab the data needed for the pipeline
    logger.info("Caching AnnData and Xenium outputs from HISE")
    anndata_path = cache_anndata()
    cache_xenium_data()
    batch_ledger_path = generate_batch_ledger()
    alignment_files_path = get_alignment_files()
    additional_tiff_path = get_additional_tiff_images()

    logger.info("Building processing manifest")
    processing_manifest = generate_processing_manifest(
        anndata_path, batch_ledger_path, alignment_files_path, additional_tiff_path
    )

    logger.info("Done: %s", processing_manifest)

    logger.info("Running pipeline...")
    path = run_pipeline(anndata_path)
    check_pipeline_run(path)

    logger.info('Running upload_files. This will take about 45 minutes.')
    title = generate_title('full-pipeline')
    uuids = run_upload_files(path, title)
   
    # upload files is very slow for zarr, so wait awhile...
    logger.info('Waiting for files to upload. Will check periodically...')
    cache_res = poll_upload_files(uuids)
    assert len(cache_res) == len(uuids), 'Looks like some files did not cache.'

    logger.info('Deploying app!!')
    resp = deploy_app(title, uuids)
    logger.info(resp)


if __name__ == '__main__':
    main()
