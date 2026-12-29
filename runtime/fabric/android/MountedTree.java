package dev.unikit.host;

import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.RectF;
import android.graphics.drawable.ColorDrawable;
import android.text.Layout;
import android.text.Spanned;
import android.text.TextPaint;
import android.text.style.CharacterStyle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.HorizontalScrollView;
import android.widget.ScrollView;
import android.widget.TextView;
import com.facebook.react.ReactRootView;
import com.facebook.react.uimanager.BackgroundStyleApplicator;
import com.facebook.react.uimanager.LengthPercentage;
import com.facebook.react.uimanager.style.BorderRadiusProp;
import com.facebook.react.uimanager.style.LogicalEdge;
import com.facebook.react.views.text.PreparedLayout;
import com.facebook.react.views.text.PreparedLayoutTextView;
import com.facebook.react.views.text.ReactTextView;
import com.facebook.react.views.view.ReactViewGroup;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.WeakHashMap;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class MountedTree {
    private final WeakHashMap<View, Integer> ids = new WeakHashMap<>();
    private final ArrayList<Widget> widgets = new ArrayList<>();
    private final ArrayList<RectF> covers = new ArrayList<>();
    private int next, count, inlineTag;
    private final ArrayList<Placement> placements = new ArrayList<>();

    private static final class Placement {
        final View view;
        final float x, y, alpha, scaleX, scaleY, rotation;
        final int scrollX, scrollY, visibility;

        Placement(View view) {
            this.view = view;
            x = view.getX();
            y = view.getY();
            alpha = view.getAlpha();
            scaleX = view.getScaleX();
            scaleY = view.getScaleY();
            rotation = view.getRotation();
            scrollX = view.getScrollX();
            scrollY = view.getScrollY();
            visibility = view.getVisibility();
        }

        boolean changed() {
            if (view instanceof ScrollView || view instanceof HorizontalScrollView) view.computeScroll();
            return view.getX() != x || view.getY() != y || view.getAlpha() != alpha || view.getScaleX() != scaleX ||
                    view.getScaleY() != scaleY || view.getRotation() != rotation || view.getScrollX() != scrollX ||
                    view.getScrollY() != scrollY || view.getVisibility() != visibility;
        }
    }

    boolean moved() {
        for (int i = 0; i < placements.size(); i++) if (placements.get(i).changed()) return true;
        return false;
    }

    void clear() {
        widgets.clear();
        covers.clear();
        placements.clear();
    }

    private static final class Widget {
        final View view;
        final Matrix position;
        final RectF clip;
        final float alpha;
        final int firstCover;

        Widget(View view, Matrix position, RectF clip, float alpha, int firstCover) {
            this.firstCover = firstCover;
            this.view = view;
            this.position = position;
            this.clip = clip;
            this.alpha = alpha;
        }
    }

    void drawWidgets(Canvas canvas) {
        for (Widget slot : widgets) {
            if (!slot.view.isShown()) continue;
            int save = canvas.save();
            canvas.clipRect(slot.clip);
            for (int i = slot.firstCover; i < covers.size(); i++) {
                RectF cover = covers.get(i);
                if (!RectF.intersects(slot.clip, cover)) continue;
                if (android.os.Build.VERSION.SDK_INT >= 26) canvas.clipOutRect(cover);
                else canvas.clipRect(cover, android.graphics.Region.Op.DIFFERENCE);
            }
            canvas.concat(slot.position);
            if (slot.alpha < 1) canvas.saveLayerAlpha(0, 0, slot.view.getWidth(), slot.view.getHeight(), Math.round(255 * slot.alpha));
            slot.view.draw(canvas);
            canvas.restoreToCount(save);
        }
    }

    String snapshot(ReactRootView root) {
        count = inlineTag = 0;
        clear();
        JSONArray scene = new JSONArray();
        try {
            append(scene, root, 0, 0, new Matrix(), new RectF(0, 0, root.getWidth(), root.getHeight()), 1, 0);
            return scene.toString();
        } catch (JSONException e) {
            throw new IllegalStateException("Invalid Fabric tree", e);
        }
    }

    private static String color(int argb) {
        return "rgba(" + Color.red(argb) + "," + Color.green(argb) + "," + Color.blue(argb) + "," + Color.alpha(argb) / 255f + ")";
    }

    private static JSONObject node(int tag, String kind, String style, JSONObject attrs, JSONArray children) throws JSONException {
        return new JSONObject().put("tag", tag).put("kind", kind).put("style", style).put("attrs", attrs).put("children", children);
    }

    private static boolean decoration(View view, StringBuilder css) {
        Integer bg = BackgroundStyleApplicator.getBackgroundColor(view);
        if (bg == null && view.getBackground() instanceof ColorDrawable) bg = ((ColorDrawable) view.getBackground()).getColor();
        if (bg != null) css.append("background-color:").append(color(bg)).append(';');
        float scale = view.getResources().getDisplayMetrics().density;
        LengthPercentage radius = BackgroundStyleApplicator.getBorderRadius(view, BorderRadiusProp.BORDER_RADIUS);
        if (radius != null) css.append("border-radius:").append(radius.resolve(Math.min(view.getWidth(), view.getHeight()) / scale) * scale).append("px;");
        Float width = BackgroundStyleApplicator.getBorderWidth(view, LogicalEdge.ALL);
        Integer stroke = BackgroundStyleApplicator.getBorderColor(view, LogicalEdge.ALL);
        if (width != null && width > 0) css.append("border:").append(width * scale).append("px solid ").append(color(stroke == null ? Color.BLACK : stroke)).append(';');
        return bg != null && Color.alpha(bg) == 255 && radius == null;
    }

    private static String font(TextPaint base, Spanned spans, int start, int end) {
        TextPaint paint = new TextPaint(base);
        if (spans != null && end > start) {
            for (CharacterStyle span : spans.getSpans(start, end, CharacterStyle.class)) span.updateDrawState(paint);
        }
        StringBuilder css = new StringBuilder("color:").append(color(paint.getColor())).append(";font-size:").append(paint.getTextSize()).append("px;");
        if (paint.isFakeBoldText() || paint.getTypeface() != null && paint.getTypeface().isBold()) css.append("font-weight:bold;");
        if (paint.getTypeface() != null && paint.getTypeface().isItalic()) css.append("font-style:italic;");
        if (paint.isUnderlineText()) css.append("text-decoration:underline;");
        else if (paint.isStrikeThruText()) css.append("text-decoration:line-through;");
        if (paint.getLetterSpacing() != 0) css.append("letter-spacing:").append(paint.getLetterSpacing() * paint.getTextSize()).append("px;");
        return css.toString();
    }

    private void text(View view, StringBuilder css, int id, JSONObject attrs, JSONArray children) throws JSONException {
        Layout layout;
        float offset = 0;
        if (view instanceof PreparedLayoutTextView) {
            PreparedLayout prepared = ((PreparedLayoutTextView) view).getPreparedLayout();
            if (prepared == null) return;
            layout = prepared.getLayout();
            offset = prepared.getVerticalOffset();
        } else {
            layout = ((TextView) view).getLayout();
            if (layout == null) return;
        }
        CharSequence content = layout.getText();
        TextPaint paint = new TextPaint(layout.getPaint());
        if (view instanceof TextView) paint.setColor(((TextView) view).getCurrentTextColor());
        Spanned spans = content instanceof Spanned ? (Spanned) content : null;
        int length = content.length();
        if (spans == null || spans.nextSpanTransition(0, length, CharacterStyle.class) == length) {
            css.append(font(paint, spans, 0, length));
            children.put(node(id + 1, "raw-text", "", new JSONObject().put("text", content.toString()), new JSONArray()));
        } else {
            for (int start = 0; start < length;) {
                if (++count > 8192) throw new IllegalStateException("Too many Fabric text runs");
                int end = spans.nextSpanTransition(start, length, CharacterStyle.class);
                JSONObject raw = new JSONObject().put("text", content.subSequence(start, end).toString());
                JSONObject part = node(--inlineTag, "raw-text", "", raw, new JSONArray());
                children.put(node(--inlineTag, "text", font(paint, spans, start, end), new JSONObject(), new JSONArray().put(part)));
                start = end;
            }
        }
        if (layout.getLineCount() > 0) attrs.put("text-maxline", Integer.toString(layout.getLineCount()));
        if (layout.getAlignment() == Layout.Alignment.ALIGN_CENTER) css.append("text-align:center;");
        else if (layout.getAlignment() == Layout.Alignment.ALIGN_OPPOSITE) css.append("text-align:right;");
        css.append("padding:").append(view.getPaddingTop() + offset).append("px ").append(view.getPaddingRight()).append("px ")
                .append(view.getPaddingBottom()).append("px ").append(view.getPaddingLeft()).append("px;");
    }

    private void append(JSONArray out, View view, int scrollX, int scrollY, Matrix parent, RectF clip, float opacity, int depth) throws JSONException {
        if (depth > 120 || ++count > 8192) throw new IllegalStateException("Fabric scene too large");
        placements.add(new Placement(view));
        if (view.getVisibility() != View.VISIBLE || view.getAlpha() <= 0 || view.getWidth() <= 0 || view.getHeight() <= 0) return;
        int x = view.getLeft() - scrollX, y = view.getTop() - scrollY;
        Matrix position = new Matrix(parent);
        position.preTranslate(x, y);
        position.preConcat(view.getMatrix());
        float alpha = opacity * view.getAlpha();
        boolean text = view instanceof ReactTextView || view instanceof PreparedLayoutTextView;
        if (!text && (!(view instanceof ViewGroup) || view instanceof android.webkit.WebView || view.getClass().getName().equals("com.horcrux.svg.SvgView"))) {
            RectF bounds = new RectF(0, 0, view.getWidth(), view.getHeight());
            position.mapRect(bounds);
            if (bounds.intersect(clip)) widgets.add(new Widget(view, position, bounds, alpha, covers.size()));
            return;
        }
        Integer id = ids.get(view);
        if (id == null) { id = next += 2; ids.put(view, id); }
        StringBuilder css = new StringBuilder("position:absolute;box-sizing:border-box;left:");
        css.append(x + view.getTranslationX()).append("px;top:").append(y + view.getTranslationY())
                .append("px;width:").append(view.getWidth()).append("px;height:").append(view.getHeight()).append("px;");
        if (view.getAlpha() < 1) css.append("opacity:").append(view.getAlpha()).append(';');
        if (view.getScaleX() != 1 || view.getScaleY() != 1 || view.getRotation() != 0) {
            css.append("transform:rotate(").append(view.getRotation()).append("deg) scale(").append(view.getScaleX()).append(',').append(view.getScaleY()).append(");");
        }
        boolean opaque = decoration(view, css);
        if (opaque && alpha == 1 && !widgets.isEmpty() && position.rectStaysRect()) {
            RectF bounds = new RectF(0, 0, view.getWidth(), view.getHeight());
            position.mapRect(bounds);
            if (bounds.intersect(clip)) covers.add(bounds);
        }
        JSONArray children = new JSONArray();
        JSONObject attrs = new JSONObject();
        if (text) text(view, css, id, attrs, children);
        else {
            ViewGroup group = (ViewGroup) view;
            boolean clipped = group instanceof ReactViewGroup ? "hidden".equals(((ReactViewGroup) group).getOverflow()) :
                    group instanceof ScrollView || group instanceof HorizontalScrollView || group.getClipChildren();
            if (clipped) {
                css.append("overflow:hidden;clip-path:inset(0px);");
                RectF bounds = new RectF(0, 0, view.getWidth(), view.getHeight());
                position.mapRect(bounds);
                if (!bounds.intersect(clip)) return;
                clip = bounds;
            }
            ArrayList<View> ordered = new ArrayList<>(group.getChildCount());
            for (int i = 0; i < group.getChildCount(); i++) ordered.add(group.getChildAt(i));
            ordered.sort(Comparator.comparingDouble(View::getZ));
            for (View child : ordered) append(children, child, view.getScrollX(), view.getScrollY(), position, clip, alpha, depth + 1);
        }
        out.put(node(id, text ? "text" : "view", css.toString(), attrs, children));
    }
}
