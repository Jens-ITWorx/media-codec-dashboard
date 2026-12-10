#!/bin/bash
# Bouwt een ffmpeg n8.1 met libvmaf 3.0.0 (CUDA) + dav1d, enkel voor kwaliteitsmetingen.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends git ca-certificates build-essential meson ninja-build nasm pkg-config python3 xxd >/dev/null
P=/opt/p; mkdir -p $P /src; cd /src
git clone -q --depth 1 -b n13.0.19.0 https://github.com/FFmpeg/nv-codec-headers.git
make -C nv-codec-headers install PREFIX=$P >/dev/null
git clone -q --depth 1 -b 1.5.1 https://code.videolan.org/videolan/dav1d.git || git clone -q --depth 1 -b 1.5.1 https://github.com/videolan/dav1d.git
meson setup dav1d/build dav1d --prefix=$P --libdir=lib --buildtype=release --default-library=static -Denable_tools=false -Denable_tests=false
ninja -C dav1d/build -j4 install
git clone -q --depth 1 -b v3.0.0 https://github.com/Netflix/vmaf.git
cp /ptx2c.py vmaf/libvmaf/src/ptx2c.py
sed -i "s#command : \[xxd_exe, '--include','@INPUT@', '@OUTPUT@'\],#command : [find_program('python3'), files('ptx2c.py'), '@INPUT@', '@OUTPUT@'],#" vmaf/libvmaf/src/meson.build
grep -n ptx2c vmaf/libvmaf/src/meson.build
meson setup vmaf/libvmaf/build vmaf/libvmaf --prefix=$P --libdir=lib --buildtype=release --default-library=static -Denable_cuda=true -Denable_float=true -Denable_tests=false -Denable_docs=false -Dbuilt_in_models=true
ninja -C vmaf/libvmaf/build -j4 install
git clone -q --depth 1 -b n8.1 https://github.com/FFmpeg/FFmpeg.git ffmpeg
cd ffmpeg
PKG_CONFIG_PATH=$P/lib/pkgconfig ./configure --prefix=/out/ffmpeg-vmafcuda --pkg-config-flags=--static \
  --extra-cflags="-I$P/include -I/usr/local/cuda/include" --extra-ldflags="-L$P/lib -L/usr/local/cuda/lib64" \
  --extra-libs="-lcudart_static -lstdc++ -lm -lpthread -ldl -lrt" \
  --enable-gpl --enable-nonfree --enable-version3 --disable-doc --disable-ffplay --disable-debug \
  --enable-libvmaf --enable-libdav1d --enable-ffnvcodec --enable-cuda --enable-cuvid --enable-nvdec --enable-cuda-nvcc \
  --nvccflags="-gencode arch=compute_89,code=sm_89 -O2"
make -j4
make install
/out/ffmpeg-vmafcuda/bin/ffmpeg -hide_banner -filters | grep -E "vmaf|scale_cuda|hwupload_cuda"
ldd /out/ffmpeg-vmafcuda/bin/ffmpeg
