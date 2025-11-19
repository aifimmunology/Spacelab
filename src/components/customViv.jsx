import {
  ColorPaletteExtension,
  DETAIL_VIEW_ID,
  DetailView, // component that uses MultiScaleImageLayer
  OVERVIEW_VIEW_ID,
  OverviewView,
  getDefaultInitialViewState
} from '@hms-dbmi/viv';

import DeckGL from '@deck.gl/react';

import equal from 'fast-deep-equal';
import * as React from 'react';

const areViewStatesEqual = (viewState, otherViewState) => {
  return (
    otherViewState === viewState ||
    (viewState?.zoom === otherViewState?.zoom &&
      viewState?.rotationX === otherViewState?.rotationX &&
      viewState?.rotationOrbit === otherViewState?.rotationOrbit &&
      equal(viewState?.target, otherViewState?.target))
  );
};

class VivViewerWrapper extends React.PureComponent {

  constructor(props) {
    super(props);
    this.state = {
      viewStates: {}
    };
    
    // Cached/memoized values to prevent recreation
    this._memoizedDeckGLViews = null;
    this._memoizedLayers = null;
    this._memoizedAllLayers = null;
    this._lastViewsHash = null;
    this._lastLayerPropsHash = null;
    this._lastOtherLayersHash = null;
    this._lastDeckPropsLayersHash = null;
    
    // Stable style object to prevent recreation
    this._styleObject = null;
    this._lastBackgroundColor = null;

    this.tissueLayerVisible = props.tissueLayerVisible;

    // Initialize view states
    const { viewStates } = this.state;
    const { views, viewStates: initialViewStates } = this.props;
    views.forEach(view => {
      viewStates[view.id] = view.filterViewState({
        viewState: initialViewStates.find(v => v.id === view.id)
      });
    });
    
    // Bind methods once in constructor
    this._onViewStateChange = this._onViewStateChange.bind(this);
    this.layerFilter = this.layerFilter.bind(this);
    this.onHover = this.onHover.bind(this);
    this._getCursor = this._getCursor.bind(this);
  }

  // Stable cursor function to prevent recreation
  _getCursor({ isDragging }) {
    return isDragging ? 'grabbing' : 'crosshair';
  }

  // Memoize DeckGL views to prevent recreation
  _getMemoizedDeckGLViews() {
    const { views, randomize } = this.props;
    
    // Create hash for change detection
    const viewsHash = views.map(v => `${v.id}-${v.constructor.name}-${v.height}-${v.width}`).join('|');
    
    if (this._lastViewsHash !== viewsHash || !this._memoizedDeckGLViews) {
      this._memoizedDeckGLViews = views.map(view => view.getDeckGlView());
      this._lastViewsHash = viewsHash;
    }

    // Handle randomization efficiently
    if (randomize && this._memoizedDeckGLViews.length > 1) {
      const random = Math.random();
      const randomizedIndex = Math.round(random * 1.49 * (views.length - 1));
      
      if (randomizedIndex > 0) {
        // Create new array only when randomization is needed
        const randomizedViews = [...this._memoizedDeckGLViews];
        const temp = randomizedViews[0];
        randomizedViews[0] = randomizedViews[randomizedIndex];
        randomizedViews[randomizedIndex] = temp;
        return randomizedViews;
      }
    }

    return this._memoizedDeckGLViews;
  }

  // Memoize layer generation
  _getMemoizedLayers() {
    const { views, layerProps } = this.props;
    const { viewStates } = this.state;
    
    // Create hash for change detection
    const layerPropsHash = JSON.stringify(layerProps?.map(props => ({
      // Only include properties that affect layer creation
      loader: props?.loader?.id,
      contrastLimits: props?.contrastLimits,
      channelsVisible: props?.channelsVisible,
      selections: props?.selections
    })));
    
    const viewStatesHash = JSON.stringify(viewStates);
    const combinedHash = `${layerPropsHash}-${viewStatesHash}`;
    
    if (this._lastLayerPropsHash !== combinedHash || !this._memoizedLayers) {
      this._memoizedLayers = views.map((view, i) =>
        view.getLayers({
          viewStates,
          props: {
            ...layerProps[i],
            onHover: this.onHover
          }
        })
      );
      this._lastLayerPropsHash = combinedHash;
    }

    return this._memoizedLayers;
  }

  // Memoize combined layers array
  _getMemoizedAllLayers() {
    const { otherLayers = [], deckProps } = this.props;
    
    // Create hashes for change detection
    const otherLayersHash = JSON.stringify(otherLayers.map(layer => layer.id || layer.constructor.name));
    const deckPropsLayersHash = JSON.stringify(deckProps?.layers?.map(layer => layer.id || layer.constructor.name) || []);
    
    const shouldRecalculate = (
      this._lastOtherLayersHash !== otherLayersHash ||
      this._lastDeckPropsLayersHash !== deckPropsLayersHash ||
      !this._memoizedAllLayers
    );
    
    if (shouldRecalculate) {
      const vivLayers = this._getMemoizedLayers().flat();
      this._memoizedAllLayers = [
        ...vivLayers,
        ...otherLayers,
        ...(deckProps?.layers || [])
      ];
      this._lastOtherLayersHash = otherLayersHash;
      this._lastDeckPropsLayersHash = deckPropsLayersHash;
    }

    return this._memoizedAllLayers;
  }

  // Memoize style object
  _getMemoizedStyle() {
    const { deckBackgroundColor } = this.props;
    
    if (this._lastBackgroundColor !== deckBackgroundColor || !this._styleObject) {
      this._styleObject = { backgroundColor: deckBackgroundColor };
      this._lastBackgroundColor = deckBackgroundColor;
    }
    
    return this._styleObject;
  }

  layerFilter({ layer, viewport }) {
    return true;
  }

  _onViewStateChange({ viewId, viewState, interactionState, oldViewState }) {
    const { views, onViewStateChange } = this.props;
    viewState =
      onViewStateChange?.({
        viewId,
        viewState,
        interactionState,
        oldViewState
      }) || viewState;
    
    this.setState(prevState => {
      const viewStates = {};
      views.forEach(view => {
        const currentViewState = prevState.viewStates[view.id];
        viewStates[view.id] = view.filterViewState({
          viewState: { ...viewState, id: viewId },
          oldViewState,
          currentViewState
        });
      });

      // Update size legend efficiently
      const legend = document.getElementById('size-legend-text');
      if (legend) {
        const zoom = viewStates[viewId]?.zoom ?? 0;
        const convertedDistance = 300 / Math.pow(2, zoom);
        legend.innerHTML = `${convertedDistance.toFixed(2)} μm`;
      }

      // Invalidate layer cache when view state changes significantly
      this._memoizedLayers = null;
      this._memoizedAllLayers = null;
      this._lastLayerPropsHash = null;

      return { viewStates };
    });
    return viewState;
  }

  componentDidUpdate(prevProps) {
    const { props } = this;
    const { views } = props;
    
    // Invalidate caches if views change
    if (prevProps.views !== props.views) {
      this._memoizedDeckGLViews = null;
      this._memoizedLayers = null;
      this._memoizedAllLayers = null;
      this._lastViewsHash = null;
      this._lastLayerPropsHash = null;
    }

    // Invalidate layer caches if layer props change
    if (prevProps.layerProps !== props.layerProps) {
      this._memoizedLayers = null;
      this._memoizedAllLayers = null;
      this._lastLayerPropsHash = null;
    }

    // Invalidate layer caches if other layers change
    if (prevProps.otherLayers !== props.otherLayers || prevProps.deckProps?.layers !== props.deckProps?.layers) {
      this._memoizedAllLayers = null;
      this._lastOtherLayersHash = null;
      this._lastDeckPropsLayersHash = null;
    }
    
    const viewStates = { ...this.state.viewStates };
    let anyChanged = false;
    views.forEach(view => {
      const currViewState = props.viewStates?.find(
        viewState => viewState.id === view.id
      );
      if (!currViewState) {
        return;
      }
      const prevViewState = prevProps.viewStates?.find(
        viewState => viewState.id === view.id
      );
      if (areViewStatesEqual(currViewState, prevViewState)) {
        return;
      }
      anyChanged = true;
      const { height, width } = view;
      viewStates[view.id] = view.filterViewState({
        viewState: {
          ...currViewState,
          height,
          width,
          id: view.id
        }
      });
    });
    if (anyChanged) {
      this.setState({ viewStates });
    }
  }

  static getDerivedStateFromProps(props, prevState) {
    const { views, viewStates: viewStatesProps } = props;
    
    if (
      views.some(
        view =>
          !prevState.viewStates[view.id] ||
          view.height !== prevState.viewStates[view.id].height ||
          view.width !== prevState.viewStates[view.id].width
      )
    ) {
      const viewStates = {};
      views.forEach(view => {
        const { height, width } = view;
        const currentViewState = prevState.viewStates[view.id];
        viewStates[view.id] = view.filterViewState({
          viewState: {
            ...(currentViewState ||
              viewStatesProps.find(v => v.id === view.id)),
            height,
            width,
            id: view.id
          }
        });
      });
      return { viewStates };
    }
    return prevState;
  }

  onHover(info, event) {
    const { tile, coordinate, sourceLayer: layer } = info;
    const { onHover, hoverHooks } = this.props;
    if (onHover) {
      onHover(info, event);
    }
    if (!hoverHooks || !coordinate || !layer) {
      return null;
    }
    const { handleValue = () => {}, handleCoordnate = () => {} } = hoverHooks;
    let hoverData;
    
    if (layer.id.includes('Tiled')) {
      if (!tile?.content) {
        return null;
      }
      const {
        content,
        bbox,
        index: { z }
      } = tile;
      if (!content.data || !bbox) {
        return null;
      }
      const { data, width, height } = content;
      const { left, right, top, bottom } = bbox;
      const bounds = [
        left,
        data.height < layer.tileSize ? height : bottom,
        data.width < layer.tileSize ? width : right,
        top
      ];
      if (!data) {
        return null;
      }
      const layerZoomScale = Math.max(1, 2 ** Math.round(-z));
      const dataCoords = [
        Math.floor((coordinate[0] - bounds[0]) / layerZoomScale),
        Math.floor((coordinate[1] - bounds[3]) / layerZoomScale)
      ];
      const coords = dataCoords[1] * width + dataCoords[0];
      hoverData = data.map(d => d[coords]);
    } else {
      const { channelData } = layer.props;
      if (!channelData) {
        return null;
      }
      const { data, width, height } = channelData;
      if (!data || !width || !height) {
        return null;
      }
      const bounds = [0, height, width, 0];
      const { zoom } = layer.context.viewport;
      const layerZoomScale = Math.max(1, 2 ** Math.floor(-zoom));
      const dataCoords = [
        Math.floor((coordinate[0] - bounds[0]) / layerZoomScale),
        Math.floor((coordinate[1] - bounds[3]) / layerZoomScale)
      ];
      const coords = dataCoords[1] * width + dataCoords[0];
      hoverData = data.map(d => d[coords]);
    }
    handleValue(hoverData);
    handleCoordnate(coordinate);
  }

  // Cleanup method to prevent memory leaks
  componentWillUnmount() {
    this._memoizedDeckGLViews = null;
    this._memoizedLayers = null;
    this._memoizedAllLayers = null;
    this._styleObject = null;
    this._lastViewsHash = null;
    this._lastLayerPropsHash = null;
    this._lastOtherLayersHash = null;
    this._lastDeckPropsLayersHash = null;
    this._lastBackgroundColor = null;
  }

  render() {
    const { useDevicePixels = true, deckProps } = this.props;
    const { viewStates } = this.state;
    
    // Use memoized computations
    const deckGLViews = this._getMemoizedDeckGLViews();
    const allLayers = this._getMemoizedAllLayers();
    const styleObject = this._getMemoizedStyle();

    return (
      <DeckGL
        {...(deckProps ?? {})}
        layerFilter={this.layerFilter}
        layers={allLayers}
        onViewStateChange={this._onViewStateChange}
        views={deckGLViews}
        viewState={viewStates}
        useDevicePixels={useDevicePixels}
        getCursor={this._getCursor}
        style={styleObject}
      />
    );
  }
}

// Optimized PictureInPictureViewer with memoization
const PictureInPictureViewer = React.memo((props) => {
  const {
    loader,
    contrastLimits,
    colors,
    channelsVisible,
    viewStates: viewStatesProp,
    colormap,
    overview,
    overviewOn,
    selections,
    hoverHooks = { handleValue: () => {}, handleCoordinate: () => {} },
    height,
    width,
    lensEnabled = false,
    lensSelection = 0,
    lensRadius = 100,
    lensBorderColor = [255, 255, 255],
    lensBorderRadius = 0.02,
    clickCenter = true,
    transparentColor,
    snapScaleBar = false,
    onViewStateChange,
    onHover,
    onViewportLoad,
    extensions = [new ColorPaletteExtension()],
    deckProps,
    otherLayers,
    deckBackgroundColor,
    tissueLayerVisible,
  } = props;

  // Memoize detail view state
  const detailViewState = React.useMemo(() => {
    return viewStatesProp?.find(v => v.id === DETAIL_VIEW_ID);
  }, [viewStatesProp]);

  // Memoize base view state
  const baseViewState = React.useMemo(() => {
    return (
      detailViewState ||
      getDefaultInitialViewState(loader, { height, width }, 0.5)
    );
  }, [loader, detailViewState, height, width]);

  // Memoize views array -- this is where the ome-tiff layer is avtually created
  const views = React.useMemo(() => {
    const detailView = new DetailView({
      id: DETAIL_VIEW_ID,
      height,
      width,
      snapScaleBar,
    });
    
    const viewsArray = [detailView];
    
    if (overviewOn && loader && tissueLayerVisible) {
      const overviewView = new OverviewView({
        id: OVERVIEW_VIEW_ID,
        loader,
        detailHeight: height,
        detailWidth: width,
        clickCenter,
        ...overview
      });
      viewsArray.push(overviewView);
    }
    
    return viewsArray;
  }, [height, width, snapScaleBar, overviewOn, loader, clickCenter, overview, tissueLayerVisible]);

  // Memoize layer configuration
  const layerConfig = React.useMemo(() => ({
    loader,
    contrastLimits,
    colors,
    channelsVisible,
    selections,
    onViewportLoad,
    colormap,
    lensEnabled,
    lensSelection,
    lensRadius,
    lensBorderColor,
    lensBorderRadius,
    extensions,
    transparentColor,
    deckBackgroundColor,
    tissueLayerVisible,
  }), [
    loader,
    contrastLimits,
    colors,
    channelsVisible,
    selections,
    onViewportLoad,
    colormap,
    lensEnabled,
    lensSelection,
    lensRadius,
    lensBorderColor,
    lensBorderRadius,
    extensions,
    transparentColor,
    deckBackgroundColor,
    tissueLayerVisible,
  ]);


  // Memoize layer props
  const layerProps = React.useMemo(() => {
    // If tissue layer is hidden, force it invisible instead of deleting the view
    const cfg = tissueLayerVisible
      ? layerConfig
      : { 
          ...layerConfig, 
          channelsVisible: [false, false, false], 
          opacity: 0 
        };

    const props = [cfg];
    if (overviewOn && loader) {
      props.push({ 
        ...cfg, 
        lensEnabled: false 
      });
    }

  return props;
}, [layerConfig, overviewOn, loader, tissueLayerVisible]);


  // Memoize view states
  const viewStates = React.useMemo(() => {
    const states = [{ ...baseViewState, id: DETAIL_VIEW_ID }];
    if (overviewOn && loader) {
      const overviewViewState = viewStatesProp?.find(
        v => v.id === OVERVIEW_VIEW_ID
      ) || { ...baseViewState, id: OVERVIEW_VIEW_ID };
      states.push(overviewViewState);
    }
    return states;
  }, [baseViewState, overviewOn, loader, viewStatesProp]);

  if (!loader) return null;

  return (
    <VivViewer
      layerProps={layerProps}
      views={views}
      viewStates={viewStates}
      hoverHooks={hoverHooks}
      onViewStateChange={onViewStateChange}
      onHover={onHover}
      deckProps={deckProps}
      otherLayers={otherLayers}
      deckBackgroundColor={deckBackgroundColor}
      tissueLayerVisible={tissueLayerVisible}
    />
  );
});

PictureInPictureViewer.displayName = 'PictureInPictureViewer';

const VivViewer = props => <VivViewerWrapper {...props} />;

export default PictureInPictureViewer;