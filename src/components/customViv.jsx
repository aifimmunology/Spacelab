import {
  ColorPaletteExtension,
  DETAIL_VIEW_ID,
  DetailView,
  OVERVIEW_VIEW_ID,
  OverviewView,
  getDefaultInitialViewState
} from '@hms-dbmi/viv';

import DeckGL from '@deck.gl/react';

import equal from 'fast-deep-equal';
import * as React from 'react';

// shallow comparison for view states to avoid deep equal checks
const areViewStatesEqual = (viewState, otherViewState) => {
  if (otherViewState === viewState) return true;
  if (!viewState || !otherViewState) return false;
  
  return (
    viewState.zoom === otherViewState.zoom &&
    viewState.rotationX === otherViewState.rotationX &&
    viewState.rotationOrbit === otherViewState.rotationOrbit &&
    viewState.target?.[0] === otherViewState.target?.[0] &&
    viewState.target?.[1] === otherViewState.target?.[1] &&
    viewState.target?.[2] === otherViewState.target?.[2]
  );
};

// hash function for array comparison
const fastArrayHash = (arr) => {
  if (!arr) return '';
  let hash = '';
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i];
    if (item && typeof item === 'object') {
      hash += JSON.stringify(item);
    } else {
      hash += String(item);
    }
    hash += '|';
  }
  return hash;
};

class VivViewerWrapper extends React.PureComponent {
  constructor(props) {
    super(props);
    this.state = {
      viewStates: {}
    };
    
    // cached/memoized values
    this._memoizedDeckGLViews = null;
    this._memoizedLayers = null;
    this._lastViewsHash = null;
    this._lastLayerPropsHash = null;
    
    // stable objects
    this._styleObject = { backgroundColor: props.deckBackgroundColor };
    this._lastBackgroundColor = props.deckBackgroundColor;
    

    this._onViewStateChange = this._onViewStateChange.bind(this);
    this.layerFilter = this.layerFilter.bind(this);
    this.onHover = this.onHover.bind(this);
    this._getCursor = this._getCursor.bind(this);
    
    // initialize view states
    const { views, viewStates: initialViewStates } = props;
    const viewStates = {};
    for (let i = 0; i < views.length; i++) {
      const view = views[i];
      const initialState = initialViewStates.find(v => v.id === view.id);
      viewStates[view.id] = view.filterViewState({ viewState: initialState });
    }
    this.state.viewStates = viewStates;
    
    this._legendUpdateScheduled = false;
    this._lastLegendZoom = null;
  }

  _getCursor({ isDragging }) {
    return isDragging ? 'grabbing' : 'crosshair';
  }

  _getMemoizedDeckGLViews() {
    const { views, randomize } = this.props;
    
    // hash map to detect changes
    let viewsHash = '';
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      viewsHash += `${v.id}|${v.constructor.name}|${v.height}|${v.width}|`;
    }
    
    if (this._lastViewsHash !== viewsHash || !this._memoizedDeckGLViews) {
      this._memoizedDeckGLViews = new Array(views.length);
      for (let i = 0; i < views.length; i++) {
        this._memoizedDeckGLViews[i] = views[i].getDeckGlView();
      }
      this._lastViewsHash = viewsHash;
    }

    if (randomize && this._memoizedDeckGLViews.length > 1) {
      const random = Math.random();
      const randomizedIndex = Math.round(random * 1.49 * (views.length - 1));
      
      if (randomizedIndex > 0) {
        const randomizedViews = this._memoizedDeckGLViews.slice();
        const temp = randomizedViews[0];
        randomizedViews[0] = randomizedViews[randomizedIndex];
        randomizedViews[randomizedIndex] = temp;
        return randomizedViews;
      }
    }

    return this._memoizedDeckGLViews;
  }

  _getMemoizedLayers() {
    const { views, layerProps } = this.props;
    const { viewStates } = this.state;
    
    let layerPropsHash = '';
    for (let i = 0; i < layerProps.length; i++) {
      const props = layerProps[i];
      layerPropsHash += `${props?.loader?.id}|${fastArrayHash(props?.contrastLimits)}|${fastArrayHash(props?.channelsVisible)}|`;
    }
    
    // detect views state changes
    let viewStatesHash = '';
    const viewIds = Object.keys(viewStates);
    for (let i = 0; i < viewIds.length; i++) {
      const id = viewIds[i];
      const vs = viewStates[id];
      viewStatesHash += `${id}|${vs.zoom}|${vs.target?.[0]}|${vs.target?.[1]}|`;
    }
    
    const combinedHash = `${layerPropsHash}${viewStatesHash}`;
    
    if (this._lastLayerPropsHash !== combinedHash || !this._memoizedLayers) {
      this._memoizedLayers = new Array(views.length);
      for (let i = 0; i < views.length; i++) {
        this._memoizedLayers[i] = views[i].getLayers({
          viewStates,
          props: {
            ...layerProps[i],
            onHover: this.onHover
          }
        });
      }
      this._lastLayerPropsHash = combinedHash;
    }

    return this._memoizedLayers;
  }

  _getMemoizedAllLayers() {
    const { otherLayers = [], deckProps } = this.props;
    
    // always recalculate - don't cache at all for otherLayers
    // this ensures any changes in the layers flow through immediately
    // need to think about a better way to handle this
    const vivLayers = this._getMemoizedLayers();
    const flatVivLayers = [];
    for (let i = 0; i < vivLayers.length; i++) {
      const layers = vivLayers[i];
      for (let j = 0; j < layers.length; j++) {
        flatVivLayers.push(layers[j]);
      }
    }
    
    return [
      ...flatVivLayers,
      ...otherLayers,
      ...(deckProps?.layers || [])
    ];
  }

  _getMemoizedStyle() {
    const { deckBackgroundColor } = this.props;
    
    if (this._lastBackgroundColor !== deckBackgroundColor) {
      this._styleObject = { backgroundColor: deckBackgroundColor };
      this._lastBackgroundColor = deckBackgroundColor;
    }
    
    return this._styleObject;
  }

  layerFilter({ layer, viewport }) {
    return true;
  }

  _updateSizeLegend(zoom) {
    // skip legend updates if zoom hasn't changed enough
    if (this._lastLegendZoom !== null && Math.abs(zoom - this._lastLegendZoom) < 0.01) {
      return;
    }
    
    if (this._legendUpdateScheduled) return;
    
    this._legendUpdateScheduled = true;
    requestAnimationFrame(() => {
      this._legendUpdateScheduled = false;
      const legend = document.getElementById('size-legend-text');
      if (legend) {
        const convertedDistance = 300 / Math.pow(2, zoom);
        legend.textContent = `${convertedDistance.toFixed(0)} μm`;
        this._lastLegendZoom = zoom;
      }
    });
  }

  _onViewStateChange({ viewId, viewState, interactionState, oldViewState }) {
    const { views, onViewStateChange } = this.props;

    if (onViewStateChange) {
      const newViewState = onViewStateChange({
        viewId,
        viewState,
        interactionState,
        oldViewState
      });
      if (newViewState) viewState = newViewState;
    }
    
    this.setState(prevState => {
      const viewStates = {};
      let hasChanges = false;
      
      for (let i = 0; i < views.length; i++) {
        const view = views[i];
        const currentViewState = prevState.viewStates[view.id];
        const newState = view.filterViewState({
          viewState: { ...viewState, id: viewId },
          oldViewState,
          currentViewState
        });
        
        viewStates[view.id] = newState;
        
        if (!areViewStatesEqual(currentViewState, newState)) {
          hasChanges = true;
        }
      }

      // update legend with throttling
      const zoom = viewStates[viewId]?.zoom ?? 0;
      this._updateSizeLegend(zoom);

      // only invalidate caches if there were actual changes
      if (hasChanges) {
        this._memoizedLayers = null;
        this._lastLayerPropsHash = null;
      }

      return { viewStates };
    });
    
    return viewState;
  }

  componentDidUpdate(prevProps) {
    const { props } = this;
    const { views } = props;
    
    // reference equality checks first
    if (prevProps.views !== props.views) {
      this._memoizedDeckGLViews = null;
      this._memoizedLayers = null;
      this._memoizedAllLayers = null;
      this._lastViewsHash = null;
      this._lastLayerPropsHash = null;
    }

    if (prevProps.layerProps !== props.layerProps) {
      this._memoizedLayers = null;
      this._memoizedAllLayers = null;
      this._lastLayerPropsHash = null;
    }

    if (prevProps.otherLayers !== props.otherLayers || 
        prevProps.deckProps?.layers !== props.deckProps?.layers) {
      this._memoizedAllLayers = null;
      this._lastOtherLayersHash = null;
      this._lastDeckPropsLayersHash = null;
    }
    
    const viewStates = {};
    let anyChanged = false;
    
    for (let i = 0; i < views.length; i++) {
      const view = views[i];
      const currViewState = props.viewStates?.find(vs => vs.id === view.id);
      
      if (!currViewState) {
        viewStates[view.id] = this.state.viewStates[view.id];
        continue;
      }
      
      const prevViewState = prevProps.viewStates?.find(vs => vs.id === view.id);
      
      if (areViewStatesEqual(currViewState, prevViewState)) {
        viewStates[view.id] = this.state.viewStates[view.id];
        continue;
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
    }
    
    if (anyChanged) {
      this.setState({ viewStates });
    }
  }

  static getDerivedStateFromProps(props, prevState) {
    const { views, viewStates: viewStatesProps } = props;
    
    let needsUpdate = false;
    for (let i = 0; i < views.length; i++) {
      const view = views[i];
      const prevViewState = prevState.viewStates[view.id];
      if (!prevViewState || 
          view.height !== prevViewState.height || 
          view.width !== prevViewState.width) {
        needsUpdate = true;
        break;
      }
    }
    
    if (needsUpdate) {
      const viewStates = {};
      for (let i = 0; i < views.length; i++) {
        const view = views[i];
        const { height, width } = view;
        const currentViewState = prevState.viewStates[view.id];
        viewStates[view.id] = view.filterViewState({
          viewState: {
            ...(currentViewState || viewStatesProps.find(v => v.id === view.id)),
            height,
            width,
            id: view.id
          }
        });
      }
      return { viewStates };
    }
    
    return null;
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
      if (!tile?.content) return null;
      
      const { content, bbox, index: { z } } = tile;
      if (!content.data || !bbox) return null;
      
      const { data, width, height } = content;
      const { left, right, top, bottom } = bbox;
      const bounds = [
        left,
        data.height < layer.tileSize ? height : bottom,
        data.width < layer.tileSize ? width : right,
        top
      ];
      
      const layerZoomScale = Math.max(1, 2 ** Math.round(-z));
      const dataCoords = [
        Math.floor((coordinate[0] - bounds[0]) / layerZoomScale),
        Math.floor((coordinate[1] - bounds[3]) / layerZoomScale)
      ];
      const coords = dataCoords[1] * width + dataCoords[0];
      
      hoverData = new Array(data.length);
      for (let i = 0; i < data.length; i++) {
        hoverData[i] = data[i][coords];
      }
    } else {
      const { channelData } = layer.props;
      if (!channelData) return null;
      
      const { data, width, height } = channelData;
      if (!data || !width || !height) return null;
      
      const bounds = [0, height, width, 0];
      const { zoom } = layer.context.viewport;
      const layerZoomScale = Math.max(1, 2 ** Math.floor(-zoom));
      const dataCoords = [
        Math.floor((coordinate[0] - bounds[0]) / layerZoomScale),
        Math.floor((coordinate[1] - bounds[3]) / layerZoomScale)
      ];
      const coords = dataCoords[1] * width + dataCoords[0];
      
      hoverData = new Array(data.length);
      for (let i = 0; i < data.length; i++) {
        hoverData[i] = data[i][coords];
      }
    }
    
    handleValue(hoverData);
    handleCoordnate(coordinate);
  }

  componentWillUnmount() {
    // Clear all caches
    this._memoizedDeckGLViews = null;
    this._memoizedLayers = null;
    this._styleObject = null;
    this._lastViewsHash = null;
    this._lastLayerPropsHash = null;
    this._lastBackgroundColor = null;
    this._lastLegendZoom = null;
  }

  getCanvas() {
    console.log('this.deck:', this.deck);
    return this.deck?.getCanvas() ?? null;
  }

  render() {
    const { deckProps } = this.props;
    const { viewStates } = this.state;
    
    return (
      <DeckGL
        ref={(r) => (this.deck = r?.deck ?? null)} 
        {...(deckProps ?? {})}
        layerFilter={this.layerFilter}
        layers={this._getMemoizedAllLayers()}
        onViewStateChange={this._onViewStateChange}
        views={this._getMemoizedDeckGLViews()}
        viewState={viewStates}
        useDevicePixels={false}
        getCursor={this._getCursor}
        style={this._getMemoizedStyle()}
      />
    );
  }
}


const PictureInPictureViewer = (props) => {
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
    hoverHooks,
    height,
    width,
    lensEnabled = false,
    lensSelection = 0,
    lensRadius = 100,
    lensBorderColor,
    lensBorderRadius = 0.02,
    clickCenter = true,
    transparentColor,
    snapScaleBar = false,
    onViewStateChange,
    onHover,
    onViewportLoad,
    extensions,
    deckProps,
    otherLayers,
    deckBackgroundColor,
    tissueLayerVisible,
    ref
  } = props;

  // memoize detail view state
  const detailViewState = React.useMemo(() => {
    return viewStatesProp?.find(v => v.id === DETAIL_VIEW_ID);
  }, [viewStatesProp]);

  // memoize base view state
  const baseViewState = React.useMemo(() => {
    return (
      detailViewState ||
      getDefaultInitialViewState(loader, { height, width }, 0.5)
    );
  }, [loader, detailViewState, height, width]);

  // memoize views array
  const views = React.useMemo(() => {
    const detailView = new DetailView({ id: DETAIL_VIEW_ID, height, width, snapScaleBar });
    const viewsArray = [detailView];
    
    if (overviewOn && loader && tissueLayerVisible) {
      const overviewView = new OverviewView({
        id: OVERVIEW_VIEW_ID,
        loader,
        detailHeight: height,
        detailWidth: width,
        clickCenter
      });
      viewsArray.push(overviewView);
    }

    return viewsArray;
  }, [height, width, snapScaleBar, overviewOn, loader, tissueLayerVisible, clickCenter]);

  // memoize extensions array
  const memoizedExtensions = React.useMemo(() => {
    return extensions || [new ColorPaletteExtension()];
  }, [extensions]);

  // memoize border color array
  const memoizedLensBorderColor = React.useMemo(() => {
    return lensBorderColor || [255, 255, 255];
  }, [lensBorderColor]);

  // memoize hover hooks
  const memoizedHoverHooks = React.useMemo(() => {
    return hoverHooks || { handleValue: () => {}, handleCoordinate: () => {} };
  }, [hoverHooks]);

  // dont memoize otherLayers. let it pass through directly to trigger updates
  const memoizedOtherLayers = otherLayers || [];

  // memoize layer configuration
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
    lensBorderColor: memoizedLensBorderColor,
    lensBorderRadius,
    extensions: memoizedExtensions,
    transparentColor,
    deckBackgroundColor,
    tissueLayerVisible,
    ref,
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
    memoizedLensBorderColor,
    lensBorderRadius,
    memoizedExtensions,
    transparentColor,
    deckBackgroundColor,
    tissueLayerVisible,
    ref,
  ]);

  // memoize layer props
  const layerProps = React.useMemo(() => {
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

  // memoize view states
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
    <VivViewerWrapper
      layerProps={layerProps}
      views={views}
      viewStates={viewStates}
      hoverHooks={memoizedHoverHooks}
      onViewStateChange={onViewStateChange}
      onHover={onHover}
      deckProps={deckProps}
      otherLayers={memoizedOtherLayers}
      deckBackgroundColor={deckBackgroundColor}
      tissueLayerVisible={tissueLayerVisible}
      ref={ref}
    />
  );
};

PictureInPictureViewer.displayName = 'PictureInPictureViewer';

export default PictureInPictureViewer;