/**
 * Place photos from Google Places (New), loaded through the Wayfarer server so the API key stays there.
 *
 * Google's terms: photo references and images are not stored on the device. They live in memory for the
 * session only (expo-image `cachePolicy="memory"`, module-level maps below). Every photo is shown with its
 * author attributions, and screens that show Places content also show the "Google Maps" attribution.
 */
import { ComponentRef, createContext, ReactNode, useContext, useEffect, useRef, useState } from 'react';
import {
  Alert, Animated, FlatList, Linking, Pressable, ScrollView, ScrollViewProps, StatusBar, StyleSheet, Text, View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiUrl, Photo, Place, request } from './travel';

type Icon = keyof typeof Ionicons.glyphMap;
const green = '#123b34';
/** Requested image widths in pixels. Each displayed image is one billed Place Photos request. */
export const PHOTO_WIDTH = { thumb: 320, cover: 1200, gallery: 1200, full: 1600 } as const;

export function photoUrl(photo: Photo, width: number) {
  return apiUrl + '/photo/' + photo.name + '?w=' + width;
}
function openLink(url?: string) {
  if (!url || !/^https:\/\//i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert('Could not open link', 'Try again in a moment.'));
}

// ---- Photos for built-in sample places ----
// Sample places have no Google place ID. When a Places service is connected, the server finds the matching
// Google place near the sample's coordinates, and its photos come from that place ID. Kept for the session only.
const matches = new Map<string, Promise<Photo[]>>();
function matchPhotos(place: Place & { region?: string }) {
  let found = matches.get(place.id);
  if (!found) {
    const query = [place.title, place.address, place.region].filter(Boolean).join(', ');
    found = request<{ photos?: Photo[] }>('/photos/match', { query, point: place.point }).then(r => r.photos ?? []);
    // Let a later view try again after a network error.
    found.catch(() => matches.delete(place.id));
    matches.set(place.id, found);
  }
  return found;
}

/** Photos for a place: its own Google photos, or, for a sample place, those of the matching Google place. */
export function usePhotos(place: Place | undefined, enabled = true): { photos: Photo[]; loading: boolean } {
  const direct = place?.photos;
  const canMatch = Boolean(apiUrl && place?.example && !direct);
  const [matched, setMatched] = useState<{ id: string; photos: Photo[] }>();
  useEffect(() => {
    if (!place || !canMatch || !enabled) return;
    let active = true;
    matchPhotos(place).then(
      photos => { if (active) setMatched({ id: place.id, photos }); },
      () => { if (active) setMatched({ id: place.id, photos: [] }); },
    );
    return () => { active = false; };
  }, [place?.id, canMatch, enabled]);
  if (!place || (!direct && !canMatch)) return { photos: [], loading: false };
  if (direct) return { photos: direct, loading: false };
  return matched?.id === place.id ? { photos: matched.photos, loading: false } : { photos: [], loading: true };
}

// ---- Lazy loading ----
type Viewport = { add: (check: () => void) => () => void };
const ViewportContext = createContext<Viewport | null>(null);
/** A ScrollView that tells photos inside it when they scroll near the screen, so they load only then. */
export function LazyScrollView({ onScroll, onLayout, onContentSizeChange, ...props }: ScrollViewProps) {
  const [listeners] = useState(() => new Set<() => void>());
  const [viewport] = useState<Viewport>(() => ({
    add: check => { listeners.add(check); return () => { listeners.delete(check); }; },
  }));
  const notify = () => listeners.forEach(check => check());
  return <ViewportContext.Provider value={viewport}>
    <ScrollView {...props} scrollEventThrottle={120}
      onScroll={event => { notify(); onScroll?.(event); }}
      onLayout={event => { notify(); onLayout?.(event); }}
      onContentSizeChange={(w, h) => { notify(); onContentSizeChange?.(w, h); }} />
  </ViewportContext.Provider>;
}
/** True once the view has come within about half a screen of the visible area. Outside a LazyScrollView, true at once. */
export function useInView() {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const viewport = useContext(ViewportContext);
  const [seen, setSeen] = useState(!viewport);
  const { height } = useWindowDimensions();
  const check = () => ref.current?.measureInWindow((_x, y, _w, h) => {
    if (h > 0 && y < height * 1.5 && y + h > -height * 0.5) setSeen(true);
  });
  useEffect(() => {
    if (seen || !viewport) return;
    const remove = viewport.add(check);
    const timer = setTimeout(check, 60);
    return () => { remove(); clearTimeout(timer); };
  }, [seen, viewport, height]);
  return { ref, seen, onLayout: seen ? undefined : check };
}

/** The first photo of a place, loaded when it scrolls into view. Attach `ref` and `onLayout` to the photo's frame. */
export function useCover(place: Place | undefined, enabled = true) {
  const view = useInView();
  const { photos, loading } = usePhotos(enabled ? place : undefined, view.seen);
  return { ...view, photo: photos[0] as Photo | undefined, loading };
}

// ---- Building blocks ----
function Skeleton({ dark = false }: { dark?: boolean }) {
  const pulse = useRef(new Animated.Value(0.5)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0.5, duration: 750, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [pulse]);
  return <Animated.View accessibilityLabel="Loading photo" style={[StyleSheet.absoluteFill, dark ? s.skeletonDark : s.skeleton, { opacity: pulse }]} />;
}
/** Shown when a place has no photos or a photo can't load. */
function Fallback({ icon = 'image-outline', dark = false, label, large = false, plain = false }: {
  icon?: Icon; dark?: boolean; label?: string; large?: boolean; plain?: boolean;
}) {
  return <View style={[StyleSheet.absoluteFill, s.fallback, dark && s.fallbackDark]}>
    {!plain && <Ionicons name={icon} size={large ? 40 : 22} color={dark ? 'rgba(243,224,168,0.55)' : '#5f7f71'} />}
    {!!label && <Text style={[s.fallbackText, dark && s.fallbackTextDark]}>{label}</Text>}
  </View>;
}
/** One photo filling its parent, with a skeleton until it loads and the fallback if it fails. */
function PhotoImage({ photo, width, fit = 'cover', label, dark = false, icon, plain }: {
  photo: Photo; width: number; fit?: 'cover' | 'contain'; label?: string; dark?: boolean; icon?: Icon; plain?: boolean;
}) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  if (state === 'failed') return <Fallback icon={icon} dark={dark} plain={plain} />;
  return <>
    {state === 'loading' && <Skeleton dark={dark} />}
    <Image source={{ uri: photoUrl(photo, width) }} style={StyleSheet.absoluteFill} contentFit={fit}
      transition={220} cachePolicy="memory" recyclingKey={photo.name} accessibilityLabel={label}
      onLoad={() => setState('ready')} onError={() => setState('failed')} />
  </>;
}
/** What fills a cover frame: the photo, a skeleton while it is pending, or the fallback. */
export function CoverImage({ seen, photo, loading, width = PHOTO_WIDTH.thumb, icon, dark = false, label, plain }: {
  seen: boolean; photo?: Photo; loading: boolean; width?: number; icon?: Icon; dark?: boolean; label?: string;
  /** Fallback without an icon, for covers with text on top. */
  plain?: boolean;
}) {
  if (photo) return seen ? <PhotoImage key={photo.name} photo={photo} width={width} icon={icon} dark={dark} label={label} plain={plain} /> : <Skeleton dark={dark} />;
  return loading ? <Skeleton dark={dark} /> : <Fallback icon={icon} dark={dark} plain={plain} />;
}
/** "Photo: Author", with each author linked to their Google Maps profile. Required wherever the photo is shown. */
export function PhotoCredit({ photo, light = false }: { photo?: Photo; light?: boolean }) {
  if (!photo?.authors.length) return null;
  return <Text style={[s.credit, light && s.creditLight]} numberOfLines={1}>
    Photo: {photo.authors.map((author, i) => <Text key={i}>
      {i ? ', ' : ''}
      <Text accessibilityRole={author.uri ? 'link' : undefined} onPress={author.uri ? () => openLink(author.uri) : undefined}
        style={author.uri ? s.creditLink : undefined}>{author.name}</Text>
    </Text>)}
  </Text>;
}

// ---- Screens ----
/** The destination's cover photo behind the Explore hero. `children` is drawn on top. */
export function HeroCover({ place, style, children }: { place: Place; style?: object; children: ReactNode }) {
  const cover = useCover(place);
  return <View ref={cover.ref} collapsable={false} onLayout={cover.onLayout} style={[s.hero, style]}>
    <CoverImage {...cover} width={PHOTO_WIDTH.cover} dark plain label={'Photo of ' + place.title} />
    {children}
    {!!cover.photo?.authors.length && <View style={s.heroCredit}><PhotoCredit photo={cover.photo} light /></View>}
  </View>;
}

/** A swipeable gallery of up to 10 photos. Images load one page at a time as the traveler swipes. */
export function Gallery({ place, onOpen }: { place: Place; onOpen: (index: number) => void }) {
  const { photos, loading } = usePhotos(place);
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [place.id]);
  const height = width ? Math.round(Math.min(width * 0.7, 380)) : 250;
  if (!loading && !photos.length) {
    return <View style={[s.gallery, { height: 180 }]}><Fallback icon="images-outline" label="No photos available" large /></View>;
  }
  const current = photos[Math.min(index, photos.length - 1)];
  return <View style={s.galleryWrap}>
    <View style={[s.gallery, { height }]} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      {loading || !width ? <Skeleton /> : <FlatList data={photos} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
        keyExtractor={photo => photo.name} initialNumToRender={1} maxToRenderPerBatch={1} windowSize={3}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
        renderItem={({ item, index: i }) => <Pressable onPress={() => onOpen(i)} style={{ width, height }}
          accessibilityRole="imagebutton" accessibilityLabel={'Photo ' + (i + 1) + ' of ' + photos.length + ' of ' + place.title + '. Opens full screen.'}>
          <PhotoImage photo={item} width={PHOTO_WIDTH.gallery} />
        </Pressable>} />}
      {photos.length > 1 && <View style={s.counter}><Ionicons name="images-outline" size={13} color="#fff" />
        <Text style={s.counterText}>{index + 1} / {photos.length}</Text></View>}
      {photos.length > 1 && <View style={s.dots} pointerEvents="none">{photos.map((photo, i) =>
        <View key={photo.name} style={[s.dot, i === index && s.dotOn]} />)}</View>}
    </View>
    <PhotoCredit photo={current} />
  </View>;
}

/** Full-screen photos, drawn over the current screen. Swipe between photos; pinch to zoom on iOS. */
export function PhotoViewer({ place, start, onClose }: { place: Place; start: number; onClose: () => void }) {
  const { photos } = usePhotos(place);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(start);
  if (!photos.length) return null;
  const current = photos[Math.min(index, photos.length - 1)];
  return <View style={s.viewer} accessibilityViewIsModal>
    <StatusBar barStyle="light-content" />
    <FlatList data={photos} horizontal pagingEnabled showsHorizontalScrollIndicator={false}
      initialScrollIndex={Math.min(start, photos.length - 1)} keyExtractor={photo => photo.name}
      initialNumToRender={1} maxToRenderPerBatch={1} windowSize={3}
      getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
      onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))}
      renderItem={({ item, index: i }) => <ScrollView style={{ width, height }} contentContainerStyle={{ width, height }}
        maximumZoomScale={3} minimumZoomScale={1} centerContent bouncesZoom
        showsHorizontalScrollIndicator={false} showsVerticalScrollIndicator={false}>
        <PhotoImage photo={item} width={PHOTO_WIDTH.full} fit="contain" dark
          label={'Photo ' + (i + 1) + ' of ' + photos.length + ' of ' + place.title} />
      </ScrollView>} />
    <View style={[s.viewerTop, { paddingTop: insets.top + 8, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}>
      <View style={s.flex}>
        <Text style={s.viewerTitle} numberOfLines={1}>{place.title}</Text>
        <Text style={s.viewerCount}>{index + 1} of {photos.length}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Close photos" onPress={onClose} hitSlop={8} style={s.close}>
        <Ionicons name="close" size={24} color="#fff" />
      </Pressable>
    </View>
    <View style={[s.viewerBottom, { paddingBottom: insets.bottom + 12, paddingLeft: insets.left + 16, paddingRight: insets.right + 16 }]}>
      <View style={s.flex}><PhotoCredit photo={current} light /></View>
      <Text style={s.viewerAttribution}>Google Maps</Text>
    </View>
  </View>;
}

const s = StyleSheet.create({
  flex: { flex: 1 },
  skeleton: { backgroundColor: '#dfe7da' }, skeletonDark: { backgroundColor: '#2b5a4b' },
  fallback: { backgroundColor: '#e4ece0', alignItems: 'center', justifyContent: 'center', gap: 6 },
  fallbackDark: { backgroundColor: '#225644' },
  fallbackText: { color: '#526660', fontSize: 13, fontWeight: '700' }, fallbackTextDark: { color: '#f3e0a8' },
  credit: { color: '#61736c', fontSize: 11, fontWeight: '600' }, creditLight: { color: '#fffaf0' },
  creditLink: { textDecorationLine: 'underline' },
  hero: { overflow: 'hidden', backgroundColor: '#225644' },
  heroCredit: { position: 'absolute', top: 10, right: 10, maxWidth: '70%', backgroundColor: 'rgba(0,0,0,0.38)', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 3 },
  galleryWrap: { gap: 6 },
  gallery: { borderRadius: 20, overflow: 'hidden', backgroundColor: '#e4ece0' },
  counter: { position: 'absolute', top: 10, right: 10, flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: 'rgba(0,0,0,0.5)', borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4 },
  counterText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  dots: { position: 'absolute', bottom: 10, left: 0, right: 0, flexDirection: 'row', justifyContent: 'center', gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.55)' },
  dotOn: { backgroundColor: '#fff', width: 8, height: 8, borderRadius: 4, marginTop: -1 },
  viewer: { ...StyleSheet.absoluteFill, backgroundColor: '#000' },
  viewerTop: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 10, backgroundColor: 'rgba(0,0,0,0.45)' },
  viewerTitle: { color: '#fff', fontSize: 17, fontWeight: '800' }, viewerCount: { color: 'rgba(255,255,255,0.75)', fontSize: 13, fontWeight: '600' },
  close: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.16)' },
  viewerBottom: { position: 'absolute', bottom: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 10, backgroundColor: 'rgba(0,0,0,0.45)' },
  viewerAttribution: { color: 'rgba(255,255,255,0.85)', fontSize: 12, fontWeight: '700' },
});
