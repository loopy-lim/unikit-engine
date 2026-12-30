extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/opt.h>
#include <libswscale/swscale.h>
}

#include <opus/opus.h>
#include <rtc/rtc.hpp>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <deque>
#include <memory>
#include <mutex>
#include <random>
#include <stdexcept>
#include <thread>

#if !RTC_ENABLE_MEDIA || RTC_VERSION_MAJOR != 0 || RTC_VERSION_MINOR != 24
#error "Peer media requires media-enabled libdatachannel 0.24 headers and library"
#endif

namespace {
using namespace std::chrono_literals;
constexpr int AudioClock = 48000;
constexpr int FrameSamples = 960;
constexpr uint8_t AudioPayload = 111;
constexpr size_t MaxOpusBytes = 1275;
constexpr int Width = 160;
constexpr int Height = 120;
constexpr int RgbStride = Width * 3;
constexpr int RgbBytes = RgbStride * Height;
constexpr int Fps = 5;
constexpr uint32_t VideoClock = rtc::H264RtpPacketizer::ClockRate;
constexpr uint8_t VideoPayload = 96;
constexpr auto H264Profile = "packetization-mode=1;profile-level-id=42c01f;level-asymmetry-allowed=1";
constexpr size_t MaxVideoBytes = 64 * 1024;
constexpr auto GatherTimeout = 3s;
constexpr auto PollInterval = 5ms;

template <size_t MaxQueuedFrames> struct Inbox {
    void push(rtc::binary packet) {
        std::lock_guard lock(mutex);
        if (packets.size() == MaxQueuedFrames)
            packets.pop_front();
        packets.emplace_back(std::move(packet));
    }

    rtc::binary pop() {
        std::lock_guard lock(mutex);
        if (packets.empty())
            return {};
        auto packet = std::move(packets.front());
        packets.pop_front();
        return packet;
    }

    std::mutex mutex;
    std::deque<rtc::binary> packets;
};

void checkOpus(int code) {
    if (code < 0)
        throw std::runtime_error(opus_strerror(code));
}

void checkAv(int code, const char* operation) {
    if (code >= 0)
        return;
    char message[AV_ERROR_MAX_STRING_SIZE];
    av_strerror(code, message, sizeof(message));
    throw std::runtime_error(std::string(operation) + ": " + message);
}

template <typename T, void (*Free)(T**)> struct AvDeleter {
    void operator()(T* ptr) const { Free(&ptr); }
};

using CodecContext = std::unique_ptr<AVCodecContext, AvDeleter<AVCodecContext, avcodec_free_context>>;
using Frame = std::unique_ptr<AVFrame, AvDeleter<AVFrame, av_frame_free>>;
using Packet = std::unique_ptr<AVPacket, AvDeleter<AVPacket, av_packet_free>>;
using Scaler = std::unique_ptr<SwsContext, decltype(&sws_freeContext)>;

CodecContext makeContext(const AVCodec* codec, const char* name) {
    if (!codec)
        throw std::runtime_error(std::string("FFmpeg is missing ") + name);
    CodecContext context(avcodec_alloc_context3(codec));
    if (!context)
        throw std::bad_alloc();
    context->thread_count = 1;
    return context;
}

Frame makeFrame() {
    Frame frame(av_frame_alloc());
    if (!frame)
        throw std::bad_alloc();
    return frame;
}

Frame makeFrame(AVPixelFormat format) {
    auto frame = makeFrame();
    frame->width = Width;
    frame->height = Height;
    frame->format = format;
    checkAv(av_frame_get_buffer(frame.get(), 32), "allocate video frame storage");
    return frame;
}

Packet makePacket() {
    Packet packet(av_packet_alloc());
    if (!packet)
        throw std::bad_alloc();
    return packet;
}

Scaler makeScaler(AVPixelFormat source, AVPixelFormat target) {
    Scaler scaler(
        sws_getContext(Width, Height, source, Width, Height, target, SWS_BILINEAR, nullptr, nullptr, nullptr),
        sws_freeContext);
    if (!scaler)
        throw std::runtime_error("could not create RGB/YUV video converter");
    return scaler;
}

class H264Codec {
  public:
    H264Codec() {
        encoder = makeContext(avcodec_find_encoder_by_name("libx264"), "the libx264 encoder");
        encoder->width = Width;
        encoder->height = Height;
        encoder->pix_fmt = AV_PIX_FMT_YUV420P;
        encoder->time_base = AVRational{1, Fps};
        encoder->framerate = AVRational{Fps, 1};
        encoder->gop_size = 1;
        encoder->max_b_frames = 0;
        encoder->level = 31;
        checkAv(av_opt_set(encoder->priv_data, "preset", "ultrafast", 0), "set x264 preset");
        checkAv(av_opt_set(encoder->priv_data, "tune", "zerolatency", 0), "set x264 tune");
        checkAv(av_opt_set(encoder->priv_data, "profile", "baseline", 0), "set x264 profile");
        checkAv(av_opt_set(encoder->priv_data, "x264-params", "repeat-headers=1:annexb=1", 0),
                "set x264 Annex B output");
        checkAv(avcodec_open2(encoder.get(), encoder->codec, nullptr), "open H264 encoder");

        decoder = makeContext(avcodec_find_decoder_by_name("h264"), "the software H264 decoder");
        decoder->flags |= AV_CODEC_FLAG_LOW_DELAY;
        decoder->max_pixels = 320 * 240;
        checkAv(avcodec_open2(decoder.get(), decoder->codec, nullptr), "open H264 decoder");
    }

    Packet encode(const uint8_t* packed) {
        for (int y = 0; y < Height; ++y)
            std::memcpy(rgb->data[0] + y * rgb->linesize[0], packed + y * RgbStride, RgbStride);
        checkAv(av_frame_make_writable(yuv.get()), "prepare H264 encoder frame");
        scale(toYuv, rgb, yuv);
        yuv->pts = frameIndex++;
        checkAv(avcodec_send_frame(encoder.get(), yuv.get()), "submit H264 encoder frame");
        auto packet = makePacket();
        checkAv(avcodec_receive_packet(encoder.get(), packet.get()), "read H264 packet");
        if (packet->size <= 0 || size_t(packet->size) > MaxVideoBytes)
            throw std::runtime_error("encoded H264 access unit has an unsupported size");
        return packet;
    }

    void decode(const rtc::binary& bytes, uint8_t* packed) {
        auto packet = makePacket();
        checkAv(av_new_packet(packet.get(), static_cast<int>(bytes.size())), "allocate H264 packet");
        std::memcpy(packet->data, bytes.data(), bytes.size());
        checkAv(avcodec_send_packet(decoder.get(), packet.get()), "submit H264 packet");
        auto frame = makeFrame();
        checkAv(avcodec_receive_frame(decoder.get(), frame.get()), "read decoded H264 frame");
        if (frame->width != Width || frame->height != Height || frame->format != AV_PIX_FMT_YUV420P)
            throw std::runtime_error("decoded H264 frame is not the negotiated size and format");
        scale(toRgb, frame, rgb);
        for (int y = 0; y < Height; ++y)
            std::memcpy(packed + y * RgbStride, rgb->data[0] + y * rgb->linesize[0], RgbStride);
    }

  private:
    static void scale(const Scaler& scaler, const Frame& from, const Frame& to) {
        const auto rows =
            sws_scale(scaler.get(), from->data, from->linesize, 0, Height, to->data, to->linesize);
        checkAv(rows, "convert video pixels");
        if (rows != Height)
            throw std::runtime_error("video conversion returned an incomplete frame");
    }

    CodecContext encoder;
    CodecContext decoder;
    Frame rgb = makeFrame(AV_PIX_FMT_RGB24);
    Frame yuv = makeFrame(AV_PIX_FMT_YUV420P);
    Scaler toYuv = makeScaler(AV_PIX_FMT_RGB24, AV_PIX_FMT_YUV420P);
    Scaler toRgb = makeScaler(AV_PIX_FMT_YUV420P, AV_PIX_FMT_RGB24);
    int64_t frameIndex = 0;
};

rtc::Configuration loopbackConfig() {
    rtc::Configuration config;
    config.bindAddress = "127.0.0.1";
    config.disableAutoNegotiation = true;
    config.forceMediaTransport = true;
    return config;
}

template <size_t Capacity>
void bindInbox(const std::shared_ptr<rtc::Track>& track, const std::shared_ptr<Inbox<Capacity>>& inbox,
               uint8_t payloadType, size_t maxBytes) {
    track->onFrame(
        [weakInbox = std::weak_ptr(inbox), payloadType, maxBytes](rtc::binary packet, rtc::FrameInfo info) {
            if (info.payloadType == payloadType && !packet.empty() && packet.size() <= maxBytes) {
                if (auto target = weakInbox.lock())
                    target->push(std::move(packet));
            }
        });
}

struct MediaPeer {
    MediaPeer() : pc(loopbackConfig()) {
        int status = OPUS_OK;
        encoder.reset(opus_encoder_create(AudioClock, 1, OPUS_APPLICATION_VOIP, &status));
        checkOpus(status);
        checkOpus(opus_encoder_ctl(encoder.get(), OPUS_SET_BITRATE(32000)));
        decoder.reset(opus_decoder_create(AudioClock, 1, &status));
        checkOpus(status);

        std::random_device random;
        uint32_t audioSsrc = static_cast<uint32_t>(random());
        if (audioSsrc == 0)
            audioSsrc = 1;
        uint32_t videoSsrc = static_cast<uint32_t>(random());
        if (videoSsrc == 0 || videoSsrc == audioSsrc)
            videoSsrc = audioSsrc == 1 ? 2 : 1;

        auto audio = rtc::Description::Audio("audio", rtc::Description::Direction::SendRecv);
        audio.addOpusCodec(AudioPayload);
        audio.addSSRC(audioSsrc, "unikit-audio", "unikit", "audio");
        audioTrack = pc.addTrack(audio);
        auto audioRtp = std::make_shared<rtc::RtpPacketizationConfig>(audioSsrc, "unikit-audio", AudioPayload,
                                                                      AudioClock);
        audioTimestamp = audioRtp->startTimestamp;
        audioTrack->setMediaHandler(std::make_shared<rtc::OpusRtpPacketizer>(audioRtp));
        audioTrack->chainMediaHandler(std::make_shared<rtc::OpusRtpDepacketizer>());
        audioTrack->chainMediaHandler(std::make_shared<rtc::RtcpSrReporter>(audioRtp));
        audioTrack->chainMediaHandler(std::make_shared<rtc::RtcpReceivingSession>());
        bindInbox(audioTrack, audioInbox, AudioPayload, MaxOpusBytes);

        auto video = rtc::Description::Video("video", rtc::Description::Direction::SendRecv);
        video.addH264Codec(VideoPayload, H264Profile);
        video.addSSRC(videoSsrc, "unikit-video", "unikit", "video");
        videoTrack = pc.addTrack(video);
        auto videoRtp = std::make_shared<rtc::RtpPacketizationConfig>(videoSsrc, "unikit-video", VideoPayload,
                                                                      VideoClock);
        videoTimestamp = videoRtp->startTimestamp;
        constexpr auto separator = rtc::NalUnit::Separator::StartSequence;
        videoTrack->setMediaHandler(std::make_shared<rtc::H264RtpPacketizer>(separator, videoRtp));
        videoTrack->chainMediaHandler(std::make_shared<rtc::H264RtpDepacketizer>(separator));
        videoTrack->chainMediaHandler(std::make_shared<rtc::RtcpSrReporter>(videoRtp));
        videoTrack->chainMediaHandler(std::make_shared<rtc::RtcpNackResponder>());
        videoTrack->chainMediaHandler(std::make_shared<rtc::RtcpReceivingSession>());
        bindInbox(videoTrack, videoInbox, VideoPayload, MaxVideoBytes);
    }

    bool connected() const {
        return pc.state() == rtc::PeerConnection::State::Connected && audioTrack->isOpen() &&
               videoTrack->isOpen();
    }

    std::string localDescription(rtc::Description::Type type) {
        const auto deadline = std::chrono::steady_clock::now() + GatherTimeout;
        pc.setLocalDescription(type);
        while (pc.gatheringState() != rtc::PeerConnection::GatheringState::Complete) {
            if (std::chrono::steady_clock::now() >= deadline)
                throw std::runtime_error("loopback ICE gathering timed out");
            std::this_thread::sleep_for(PollInterval);
        }
        auto description = pc.localDescription();
        if (!description)
            throw std::runtime_error("missing local SDP after ICE gathering");
        return description->generateSdp();
    }

    void send(const int16_t* pcm) {
        if (!connected())
            throw std::runtime_error("Opus track is not connected");
        unsigned char packet[MaxOpusBytes];
        const auto bytes = opus_encode(encoder.get(), pcm, FrameSamples, packet, sizeof(packet));
        checkOpus(bytes);
        audioTrack->sendFrame(reinterpret_cast<const std::byte*>(packet), bytes,
                              rtc::FrameInfo(audioTimestamp));
        audioTimestamp += FrameSamples;
    }

    int receive(int16_t* pcm) {
        auto packet = audioInbox->pop();
        if (packet.empty())
            return 0;
        const auto* encoded = reinterpret_cast<const unsigned char*>(packet.data());
        if (opus_packet_get_nb_samples(encoded, packet.size(), AudioClock) != FrameSamples)
            throw std::runtime_error("received an invalid or non-20 ms Opus frame");
        const auto samples = opus_decode(decoder.get(), encoded, packet.size(), pcm, FrameSamples, 0);
        checkOpus(samples);
        return samples;
    }

    void sendVideo(const uint8_t* rgb) {
        if (!connected())
            throw std::runtime_error("H264 track is not connected");
        auto packet = videoCodec.encode(rgb);
        videoTrack->sendFrame(reinterpret_cast<const std::byte*>(packet->data), packet->size,
                              rtc::FrameInfo(videoTimestamp));
        videoTimestamp += VideoClock / Fps;
    }

    int receiveVideo(uint8_t* rgb) {
        auto packet = videoInbox->pop();
        if (packet.empty())
            return 0;
        videoCodec.decode(packet, rgb);
        return RgbBytes;
    }

    std::shared_ptr<Inbox<16>> audioInbox = std::make_shared<Inbox<16>>();
    std::shared_ptr<Inbox<4>> videoInbox = std::make_shared<Inbox<4>>();
    std::unique_ptr<OpusEncoder, decltype(&opus_encoder_destroy)> encoder{nullptr, opus_encoder_destroy};
    std::unique_ptr<OpusDecoder, decltype(&opus_decoder_destroy)> decoder{nullptr, opus_decoder_destroy};
    H264Codec videoCodec;
    std::shared_ptr<rtc::Track> audioTrack;
    std::shared_ptr<rtc::Track> videoTrack;
    uint32_t audioTimestamp = 0;
    uint32_t videoTimestamp = 0;
    rtc::PeerConnection pc;
};

template <typename Function> int safely(char* error, size_t size, Function function) noexcept {
    try {
        return function();
    } catch (const std::exception& ex) {
        std::snprintf(error, size, "%s", ex.what());
    } catch (...) {
        std::snprintf(error, size, "%s", "unknown native media error");
    }
    return -1;
}

int writeSdp(const std::string& sdp, char* out, size_t capacity) {
    if (sdp.size() > capacity)
        throw std::runtime_error("local SDP exceeds the supported size");
    std::memcpy(out, sdp.data(), sdp.size());
    return static_cast<int>(sdp.size());
}
}

extern "C" int unikit_rustra_media_new(MediaPeer** out, char* error, size_t size) noexcept {
    return safely(error, size, [&] {
        *out = new MediaPeer;
        return 0;
    });
}

extern "C" void unikit_rustra_media_drop(MediaPeer* peer) noexcept { delete peer; }

extern "C" bool unikit_rustra_media_connected(const MediaPeer* peer) noexcept { return peer->connected(); }

extern "C" int unikit_rustra_media_offer(MediaPeer* peer, char* out, size_t capacity, char* error,
                                         size_t size) noexcept {
    return safely(error, size, [&] {
        return writeSdp(peer->localDescription(rtc::Description::Type::Offer), out, capacity);
    });
}

extern "C" int unikit_rustra_media_accept(MediaPeer* peer, const char* offer, size_t len, char* out,
                                          size_t capacity, char* error, size_t size) noexcept {
    return safely(error, size, [&] {
        peer->pc.setRemoteDescription(
            rtc::Description(std::string(offer, len), rtc::Description::Type::Offer));
        return writeSdp(peer->localDescription(rtc::Description::Type::Answer), out, capacity);
    });
}

extern "C" int unikit_rustra_media_answer(MediaPeer* peer, const char* answer, size_t len, char* error,
                                          size_t size) noexcept {
    return safely(error, size, [&] {
        peer->pc.setRemoteDescription(
            rtc::Description(std::string(answer, len), rtc::Description::Type::Answer));
        return 0;
    });
}

extern "C" int unikit_rustra_media_send(MediaPeer* peer, const int16_t* pcm, char* error,
                                        size_t size) noexcept {
    return safely(error, size, [&] {
        peer->send(pcm);
        return 0;
    });
}

extern "C" int unikit_rustra_media_receive(MediaPeer* peer, int16_t* pcm, char* error, size_t size) noexcept {
    return safely(error, size, [&] { return peer->receive(pcm); });
}

extern "C" int unikit_rustra_media_send_video(MediaPeer* peer, const uint8_t* rgb, size_t length, char* error,
                                              size_t size) noexcept {
    return safely(error, size, [&] {
        if (length != RgbBytes)
            throw std::invalid_argument("invalid RGB24 frame length");
        peer->sendVideo(rgb);
        return 0;
    });
}

extern "C" int unikit_rustra_media_receive_video(MediaPeer* peer, uint8_t* rgb, size_t length, char* error,
                                                 size_t size) noexcept {
    return safely(error, size, [&] {
        if (length != RgbBytes)
            throw std::invalid_argument("invalid RGB24 buffer length");
        return peer->receiveVideo(rgb);
    });
}
