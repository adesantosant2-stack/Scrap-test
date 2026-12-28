<?php
/**
 * Plugin Name: Ayun Film Embed
 * Description: Menanam pemutar film Ayun (/embed) lewat iframe dengan ID tersegel berbatas waktu. Shortcode: [ayun_film]
 * Version: 1.0.0
 * Author: Ayun
 * License: GPL-2.0-or-later
 *
 * Cara pakai:
 * 1. Salin folder `ayun-film` ke wp-content/plugins/, lalu aktifkan di menu Plugins.
 * 2. Tentukan AYUN_APP_URL (domain aplikasi Vercel Anda). Bisa diedit di bawah
 *    atau ditulis di wp-config.php:  define('AYUN_APP_URL', 'https://app-anda.vercel.app');
 * 3. Pastikan domain WordPress Anda terdaftar di AYUN_ALLOWED_PARENTS pada aplikasi.
 * 4. Tulis shortcode [ayun_film] di halaman/tulisan. Opsi: max_width="420" title="Mas Otot".
 *
 * Plugin ini TIDAK memegang MEDIA_MASTER_SECRET. Pemutar meminta ID embed ke gateway
 * aplikasi memakai HTTP dari server WordPress, lalu ID di-cache sebentar (transient).
 * Jika situs memakai plugin cache halaman penuh, kecualikan halaman yang memakai
 * shortcode ini agar ID tidak ikut ter-cache sampai kedaluwarsa.
 */

if (!defined('ABSPATH')) {
    exit;
}

if (!defined('AYUN_APP_URL')) {
    define('AYUN_APP_URL', 'https://GANTI-DENGAN-APP-ANDA.vercel.app');
}

/**
 * Origin situs WordPress ini (skema + host + port), tanpa garis miring penutup.
 */
function ayun_film_site_origin()
{
    $parts = wp_parse_url(home_url('/'));
    $origin = (isset($parts['scheme']) ? $parts['scheme'] : 'https') . '://' . (isset($parts['host']) ? $parts['host'] : '');
    if (!empty($parts['port'])) {
        $origin .= ':' . $parts['port'];
    }
    return $origin;
}

/**
 * Minta ID embed ke gateway. Mengembalikan string ID atau WP_Error.
 */
function ayun_film_get_embed_id($force = false)
{
    $app = untrailingslashit(AYUN_APP_URL);
    $cache_key = 'ayun_embed_id_' . md5($app . '|' . ayun_film_site_origin());

    if (!$force) {
        $cached = get_transient($cache_key);
        if (is_string($cached) && $cached !== '') {
            return $cached;
        }
    }

    $origin = ayun_film_site_origin();
    $response = wp_remote_post(
        $app . '/api/gateway',
        array(
            'timeout' => 8,
            'headers' => array(
                'content-type' => 'application/json',
                'origin' => $origin,
                'referer' => home_url('/'),
            ),
            'body' => wp_json_encode(array('o' => 'emb')),
        )
    );

    if (is_wp_error($response)) {
        return new WP_Error('ayun_http', 'Tidak bisa menghubungi gateway Ayun: ' . $response->get_error_message());
    }

    $code = (int) wp_remote_retrieve_response_code($response);
    $data = json_decode(wp_remote_retrieve_body($response), true);

    if ($code !== 200 || empty($data['i'])) {
        return new WP_Error(
            'ayun_gateway',
            'Gateway Ayun menolak permintaan (HTTP ' . $code . '). Periksa AYUN_APP_URL dan pastikan origin ' . $origin . ' ada di AYUN_ALLOWED_PARENTS.'
        );
    }

    $expires_ms = isset($data['e']) ? (float) $data['e'] : 0;
    $remaining = (int) floor(($expires_ms / 1000) - time());
    $cache_seconds = min(240, $remaining - 20);
    if ($cache_seconds >= 10) {
        set_transient($cache_key, $data['i'], $cache_seconds);
    }

    return $data['i'];
}

/**
 * Shortcode [ayun_film].
 */
function ayun_film_shortcode($atts = array())
{
    $atts = shortcode_atts(
        array(
            'title' => 'Mas Otot',
            'max_width' => '420',
            'ratio' => '9 / 16',
        ),
        $atts,
        'ayun_film'
    );

    $id = ayun_film_get_embed_id();
    if (is_wp_error($id)) {
        if (current_user_can('manage_options')) {
            return '<p class="ayun-film-error" style="font-size:13px;color:#a33">Ayun Film: ' . esc_html($id->get_error_message()) . '</p>';
        }
        return '';
    }

    $src = untrailingslashit(AYUN_APP_URL) . '/embed?id=' . rawurlencode($id);
    $max_width = (int) $atts['max_width'];
    if ($max_width < 200 || $max_width > 1400) {
        $max_width = 420;
    }
    $ratio = preg_replace('/[^0-9\s\/\.]/', '', (string) $atts['ratio']);
    if ($ratio === '') {
        $ratio = '9 / 16';
    }

    $style = 'position:relative;width:100%;max-width:' . $max_width . 'px;margin:0 auto;aspect-ratio:' . $ratio . ';background:#0d100b;border-radius:14px;overflow:hidden;';
    $iframe_style = 'position:absolute;inset:0;width:100%;height:100%;border:0;display:block;';

    return sprintf(
        '<div class="ayun-film" style="%1$s"><iframe src="%2$s" title="%3$s" loading="lazy" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" style="%4$s"></iframe></div>',
        esc_attr($style),
        esc_url($src),
        esc_attr($atts['title']),
        esc_attr($iframe_style)
    );
}
add_shortcode('ayun_film', 'ayun_film_shortcode');

/**
 * Segarkan ID embed saat halaman di-cache: tambahkan query ?ayun_refresh=1 bila perlu.
 * (Opsional, untuk pengujian manual.)
 */
function ayun_film_maybe_refresh()
{
    if (isset($_GET['ayun_refresh']) && $_GET['ayun_refresh'] === '1') {
        ayun_film_get_embed_id(true);
    }
}
add_action('init', 'ayun_film_maybe_refresh');
